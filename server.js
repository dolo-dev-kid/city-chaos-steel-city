const express=require('express');const path=require('path');const fs=require('fs');const crypto=require('crypto');
let MongoClient;try{({MongoClient}=require('mongodb'))}catch(e){}
const app=express();app.set('trust proxy',1);app.use(express.json({limit:'64kb'}));
const APP={"name": "City Chaos \u2014 Steel City", "slug": "city-chaos-steel-city", "db": "city_chaos"};
const DEFAULT_REF='DOLO45';const TRACK_TYPES=["visit", "game_start"];
const cleanTrackRef=v=>{const r=String(v||'').trim().toUpperCase().replace(/[^A-Z0-9_-]/g,'').slice(0,24);return r||DEFAULT_REF};
let db=null;const mem={trackEvents:[]};let memSettings=null;
async function connect(){if(!process.env.MONGODB_URI||!MongoClient)return;try{const c=new MongoClient(process.env.MONGODB_URI);await c.connect();db=c.db(process.env.MONGODB_DB||APP.db);console.log('mongo connected')}catch(e){console.error('mongo failed',e.message)}}
connect();
// --- Proprietary analytics (Legendary Legacy pattern, mirrors dolo45-merch) ---
// POST /api/track {type, ref, item, visitor}; ref uppercase, default DOLO45.
// Events land in Mongo trackEvents (in-memory fallback when DB is down).
async function recordTrack(type,ref,item,visitor){const e={type:TRACK_TYPES.includes(type)?type:'visit',ref:cleanTrackRef(ref),item:String(item||'').slice(0,120),visitorId:visitor?crypto.createHash('sha256').update(String(visitor)).digest('hex').slice(0,24):'',ts:new Date().toISOString()};if(db){try{await db.collection('trackEvents').insertOne({...e});return e}catch(err){}}mem.trackEvents.push(e);if(mem.trackEvents.length>20000)mem.trackEvents.splice(0,mem.trackEvents.length-20000);return e}
async function listTrack(){if(db){try{return await db.collection('trackEvents').find({}).sort({ts:-1}).limit(5000).toArray()}catch(e){}}return [...mem.trackEvents].reverse()}
app.post('/api/track',async(req,res)=>{const{type,ref,item,visitor}=req.body||{};const e=await recordTrack(type,ref,item,visitor);res.json({ok:true,ref:e.ref,type:e.type})});
// --- Admin PIN gate: starter PIN 0000, forced change on first sign-in ---
// The PIN is stored as a scrypt hash in Mongo settings (in-memory fallback).
// Plain-language errors only. Wesley sets his own PIN on first sign-in.
function hashPin(pin,salt){return crypto.scryptSync(String(pin),salt,32).toString('hex')}
async function getPinSettings(){if(db){try{const s=await db.collection('settings').findOne({key:'adminPin'});if(s)return s}catch(e){}}return memSettings}
async function setPinSettings(s){if(db){try{await db.collection('settings').updateOne({key:'adminPin'},{$set:{key:'adminPin',salt:s.salt,hash:s.hash,mustChange:s.mustChange}},{upsert:true});return}catch(e){}}memSettings=s}
async function ensurePin(){try{const s=await getPinSettings();if(!s){const salt=crypto.randomBytes(16).toString('hex');await setPinSettings({salt,hash:hashPin('0000',salt),mustChange:true})}}catch(e){console.error('pin init failed',e.message)}}
ensurePin();
async function checkPin(pin){const s=await getPinSettings();if(!s||!pin)return{ok:false,mustChange:true};const a=Buffer.from(hashPin(pin,s.salt)),b=Buffer.from(s.hash);return{ok:a.length===b.length&&crypto.timingSafeEqual(a,b),mustChange:!!s.mustChange}}
async function adminGate(req,res,next){const st=await checkPin(req.headers['x-admin-pin']||'');if(!st.ok)return res.status(401).json({error:'Wrong PIN. Check your PIN and try again.'});if(st.mustChange)return res.status(403).json({error:'First sign-in: set a new PIN before opening analytics.',mustChange:true});next()}
app.post('/api/admin/login',async(req,res)=>{const st=await checkPin((req.body||{}).pin||'');if(!st.ok)return res.status(401).json({error:'Wrong PIN. Check your PIN and try again.'});res.json({ok:true,mustChange:st.mustChange})});
app.post('/api/admin/change-pin',async(req,res)=>{const{currentPin,newPin}=req.body||{};const st=await checkPin(currentPin||'');if(!st.ok)return res.status(401).json({error:'That current PIN does not match. Try again.'});const np=String(newPin||'');if(np.length<4)return res.status(400).json({error:'New PIN must be at least 4 characters.'});if(np===String(currentPin))return res.status(400).json({error:'Pick a PIN that is different from the starter PIN.'});const salt=crypto.randomBytes(16).toString('hex');await setPinSettings({salt,hash:hashPin(np,salt),mustChange:false});res.json({ok:true})});
app.get('/api/admin/analytics',adminGate,async(req,res)=>{const ev=await listTrack();const rows={};const row=r=>rows[r]||(rows[r]={ref:r,visits:0,visitors:new Set(),counts:{}});let visits=0;const visitors=new Set();const byType={};const byItem={};for(const e of ev){const r=row(cleanTrackRef(e.ref));if(e.type==='visit'){visits++;r.visits++;if(e.visitorId){visitors.add(e.ref+':'+e.visitorId);r.visitors.add(e.visitorId)}}else{byType[e.type]=(byType[e.type]||0)+1;r.counts[e.type]=(r.counts[e.type]||0)+1;if(e.item)byItem[e.item]=(byItem[e.item]||0)+1}}
res.json({ok:true,app:APP.slug,storage:db?'mongo':'memory',trackedLink:req.protocol+'://'+req.get('host')+'/?ref='+DEFAULT_REF,totals:{visits,uniqueVisitors:visitors.size,byType},byRef:Object.values(rows).map(r=>({ref:r.ref,visits:r.visits,visitors:r.visitors.size,counts:r.counts})).sort((a,z)=>z.visits-a.visits),byItem:Object.entries(byItem).map(([item,count])=>({item,count})).sort((a,z)=>z.count-a.count),generatedAt:new Date().toISOString()})});
app.get('/health',(req,res)=>res.json({ok:true,app:APP.slug,db:db?'connected':'memory-fallback'}));
// Serve the existing static files unchanged; the homepage gets the small
// analytics tracker added as it is served (files on disk are not modified).
const TRACKER="<script>\n(function(){\nvar ref=new URLSearchParams(location.search).get('ref')||'';try{if(!ref)ref=localStorage.getItem('ll_ref')||''}catch(e){}\nref=String(ref).toUpperCase().replace(/[^A-Z0-9_-]/g,'').slice(0,24)||'DOLO45';try{localStorage.setItem('ll_ref',ref)}catch(e){}\nvar vid='';try{vid=localStorage.getItem('ll_vid')||'';if(!vid){vid=Math.random().toString(36).slice(2)+Date.now().toString(36);localStorage.setItem('ll_vid',vid)}}catch(e){}\nfunction track(type,item){var body=JSON.stringify({type:type,ref:ref,item:item||'',visitor:vid});try{if(navigator.sendBeacon){navigator.sendBeacon('/api/track',new Blob([body],{type:'application/json'}));return}}catch(e){}fetch('/api/track',{method:'POST',headers:{'Content-Type':'application/json'},body:body,keepalive:true}).catch(function(){})}\ntrack('visit');\nvar started=false;function gs(){if(started)return;started=true;track('game_start')}window.addEventListener('pointerdown',gs);window.addEventListener('keydown',gs);\n})();\n</script>";
function inject(html){if(html.indexOf('</body>')>-1)return html.replace('</body>',TRACKER+'</body>');return html+TRACKER}
const cache={};
function serveInjected(file){return function(req,res){fs.stat(path.join(__dirname,file),function(err,st){if(err)return res.status(404).send('Not found');const hit=cache[file];if(hit&&hit.mtime===st.mtimeMs){res.set('Content-Type','text/html');return res.send(hit.body)}fs.readFile(path.join(__dirname,file),'utf8',function(e2,data){if(e2)return res.status(404).send('Not found');const body=inject(data);cache[file]={mtime:st.mtimeMs,body};res.set('Content-Type','text/html');res.send(body)})})}}
app.get('/',serveInjected('index.html'));
app.get('/index.html',serveInjected('index.html'));
app.get('/Index.html',serveInjected('Index.html'));
app.use(function(req,res,next){if(['/server.js','/package.json','/package-lock.json','/render.yaml'].indexOf(req.path)>-1)return res.status(404).send('Not found');next()});
app.use(express.static(__dirname,{index:false}));
app.get('/admin',(req,res)=>res.sendFile(path.join(__dirname,'public','admin.html')));

const port=process.env.PORT||3000;app.listen(port,()=>console.log(APP.name,'listening',port));
