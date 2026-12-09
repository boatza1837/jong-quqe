import http from 'node:http';
import https from 'node:https';
import {readFileSync,existsSync,mkdirSync,writeFileSync,statSync,createReadStream} from 'node:fs';
import {resolve,join,extname,sep} from 'node:path';
import {one,all,run,db,users,services,rules,config,book,bookings,availability,autoSlots,reserve,bkk,online,dir,keys,random,digest,verify,fail,addDay,mins,clock,notify} from './store.js';
import {manage,updateBooking} from './manage.js';
import {validateSubscription,deliver} from './push.js';
const clients=new Set(),limits=new Map(),publicDir=resolve('public'),uploads=resolve(dir,'uploads');mkdirSync(uploads,{recursive:true});
const statuses=new Set(['done','cancelled','no_show']);
const ping=()=>{for(const r of clients)r.write('data: update\n\n')};
function rate(key,max,window){const now=Date.now();let item=limits.get(key);if(!item||item.end<now){item={n:0,end:now+window};limits.set(key,item)}if(++item.n>max)fail('กรุณารอสักครู่แล้วลองใหม่',429)}
setInterval(async()=>{for(const [k,v] of limits)if(v.end<Date.now())limits.delete(k);await run('DELETE FROM sessions WHERE expires<?',Date.now());for(const r of clients)r.write(': heartbeat\n\n')},30000).unref();
const tls=process.env.TLS_CERT&&process.env.TLS_KEY;
async function handler(req,res){
 const json=(v,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(v))};
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' https: data:; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
 try{
 const url=new URL(req.url,'http://localhost'),path=url.pathname,params=Object.fromEntries(url.searchParams);
 if(path==='/events'){if(clients.size>=500)fail('กรุณาลองใหม่',503);res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write(': connected\n\n');clients.add(res);res.on('close',()=>clients.delete(res));return}
 if(!path.startsWith('/api/')){
 if(req.method!=='GET'&&req.method!=='HEAD')fail('ไม่รองรับ',405);
 const upload=path.startsWith('/uploads/'),root=upload?uploads:publicDir;
 const html=['/','/admin','/staff','/success','/booking'].includes(path);
 const file=resolve(root,'.'+(html?'/index.html':upload?path.slice(8):path));
 if(!file.startsWith(root+sep)||!existsSync(file)||!statSync(file).isFile())fail('ไม่พบไฟล์',404);
 const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.webmanifest':'application/manifest+json','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml'};
 res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':html?'no-store':'public, max-age=300, stale-while-revalidate=600'});if(req.method==='HEAD')res.end();else createReadStream(file).pipe(res);return;
 }
 const token=(req.headers.cookie||'').match(/(?:^|;\s*)ozzi=([\w-]+)/)?.[1];
 const session=token&&await one('SELECT user FROM sessions WHERE token=? AND expires>?',digest(token),Date.now());
 const u=session&&(await users()).find(a=>a.id===Number(session.user)&&a.active);
 const auth=(admin=false)=>{if(!u)fail('กรุณาเข้าสู่ระบบ',401);if(admin&&u.role!=='admin')fail('ไม่มีสิทธิ์',403)};
 let p={};if(req.method==='POST'){
 if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)fail('Origin ไม่ถูกต้อง',403);
 if(!req.headers['content-type']?.startsWith('application/json'))fail('ต้องเป็น JSON',415);
 let size=0,parts=[];for await(const part of req){size+=part.length;if(size>(path==='/api/upload'?2900000:60000))fail('ข้อมูลใหญ่เกินไป',413);parts.push(part)}try{p=JSON.parse(Buffer.concat(parts).toString())}catch{fail('JSON ไม่ถูกต้อง')}if(!p||Array.isArray(p)||typeof p!=='object')fail('ข้อมูลไม่ถูกต้อง');
 }else if(req.method!=='GET')fail('ไม่รองรับ',405);
 const route=req.method+' '+path,ip=req.socket.remoteAddress;
 if(route==='GET /api/catalog'){
 const c=await config(),now=bkk(),day=now.slice(0,10),r=(await rules()).filter(x=>!x.staff&&x.days.includes(day)),shift=r.filter(x=>x.kind==='hours').at(-1)||c;
 const time=now.slice(11),wd=String(new Date(day+'T00:00Z').getUTCDay());
 return json({settings:c,now,dates:Array.from({length:c.advance+1},(_,i)=>addDay(day,i)),online:online(c,now)&&!r.some(x=>x.kind==='pause'&&time>=x.open&&time<x.close),open:time>=shift.open&&time<shift.close&&!c.weekly.split(',').map(s=>s.trim()).includes(wd)&&!r.some(x=>x.kind==='closed'||x.kind==='block'&&time>=x.open&&time<x.close),hours:[shift.open,shift.close],services:(await services()).filter(s=>s.active),staff:(await users()).filter(x=>x.role==='staff'&&x.active).map(({id,name,bio,photo,online})=>({id,name,bio,photo,online}))});
 }
 if(route==='GET /api/slots'&&params.auto==='1'){const s=(await services()).find(x=>x.id===+params.service&&x.active);if(!s)fail('กรุณาเลือกบริการ');return json(await autoSlots(s,params.day))}
 if(route==='GET /api/slots'){
 const h=(await users()).find(x=>x.id===+params.staff&&x.role==='staff'),s=(await services()).find(x=>x.id===+params.service);if(!h||!s)fail('ไม่พบรายการ');
 if(params.walk){auth();if(u.role!=='admin'&&(!u.walkin||u.id!==h.id))fail('ไม่มีสิทธิ์',403)}
 let exclude=0;
 if(params.move){auth(true);const b=(await bookings()).find(x=>x.id===+params.move&&x.service===s.id);if(!b)fail('ไม่พบคิว');exclude=b.id;s.duration=b.duration}
 return json(await availability(s,h,params.day,!!params.walk,exclude))}
 if(route==='POST /api/book'||route==='POST /api/walk'){let actor;if(path.endsWith('/walk')){auth();actor=u}else rate('book'+ip,15,600000);const result=await reserve(p,actor);ping();return json(result,201)}
 if(route==='POST /api/track'){rate('track'+ip,240,60000);const r=await one('SELECT * FROM bookings WHERE token=?',digest(String(p.token)));if(!r)fail('ไม่พบการจอง',404);return json(book(r))}
 const cookie=(value,age)=>res.setHeader('Set-Cookie','ozzi='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(tls||process.env.COOKIE_SECURE==='1'?'; Secure':''));
 if(route==='POST /api/login'){rate('login'+ip,25,900000);const r=await one('SELECT * FROM users WHERE login=?',String(p.login));if(!r||typeof p.password!=='string'||p.password.length>128||!verify(p.password,r.hash)||!JSON.parse(r.data).active||r.role!==p.role)fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง',401);const key=random();await run('INSERT INTO sessions VALUES(?,?,?)',digest(key),r.id,Date.now()+86400000);cookie(key,86400);return json({ok:true})}
 auth();
 if(route==='POST /api/logout'){await run('DELETE FROM sessions WHERE token=?',digest(token));if(p.endpoint)await run('DELETE FROM subscriptions WHERE endpoint=? AND user=?',p.endpoint,u.id);cookie('',0);return json({ok:true})}
 if(route==='GET /api/panel'){
  const admin=u.role==='admin',c=await config(),now=bkk(),day=now.slice(0,10),time=now.slice(11),rr=(await rules()).filter(x=>!x.staff&&x.days.includes(day)),shift=rr.filter(x=>x.kind==='hours').at(-1)||c;
  const [serviceList,userList,bookingList,ruleList,devices,logs,auditRows]=await Promise.all([services(),users(),bookings(),rules(),all('SELECT user,count(*) AS count FROM subscriptions GROUP BY user'),admin?all('SELECT * FROM notification_logs ORDER BY id DESC LIMIT 50'):[],admin?all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 50'):[]]);
  const shopOpen=time>=shift.open&&time<shift.close&&!c.weekly.split(',').map(x=>x.trim()).includes(String(new Date(day+'T00:00Z').getUTCDay()))&&!rr.some(x=>x.kind==='closed'||x.kind==='block'&&time>=x.open&&time<x.close);
  return json({shopOpen,me:u,settings:c,services:serviceList,staff:userList.filter(x=>x.role==='staff'&&(admin||x.id===u.id)),bookings:bookingList.filter(x=>admin||x.staff===u.id),rules:ruleList.filter(x=>admin||!x.staff||x.staff===u.id),devices:devices.filter(x=>admin||Number(x.user)===u.id),logs,audit:auditRows,now:bkk(),publicKey:keys.public})
 }
 if(route==='POST /api/update'){const v=await updateBooking(p,u);ping();return json(v)}
 if(route==='POST /api/manage'){auth(true);const v=await manage(p.kind,p.value,u);if(!v.affected)ping();return json(v)}
 if(route==='POST /api/upload'){auth(true);const m=String(p.image).match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);if(!m)fail('รองรับ JPG PNG WebP');const bytes=Buffer.from(m[2],'base64');if(bytes.length>2000000||!(m[1]==='png'&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'||m[1]==='jpeg'&&bytes.subarray(0,3).toString('hex')==='ffd8ff'||m[1]==='webp'&&bytes.toString('ascii',8,12)==='WEBP'))fail('ไฟล์ภาพไม่ถูกต้อง');const name=random()+'.'+(m[1]==='jpeg'?'jpg':m[1]);writeFileSync(join(uploads,name),bytes);return json({url:'/uploads/'+name})}
 if(route==='POST /api/subscribe'){validateSubscription(p);await run('INSERT INTO subscriptions(user,endpoint,data) VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user=excluded.user,data=excluded.data',u.id,p.endpoint,JSON.stringify(p));return json({ok:true})}
 if(route==='POST /api/unsubscribe'){await run('DELETE FROM subscriptions WHERE user=? AND endpoint=?',u.id,p.endpoint);return json({ok:true})}
 if(route==='POST /api/test-push'){rate('push'+u.id,10,60000);const devices=await all('SELECT id FROM subscriptions WHERE user=?',u.id);if(!devices.length)fail('ยังไม่มีอุปกรณ์รับแจ้งเตือน');for(const d of devices)await run('INSERT INTO jobs(event,user,device,payload,due) VALUES(?,?,?,?,?)',random(),u.id,d.id,JSON.stringify({title:'OZZI BARBER',body:'ข้อความทดสอบการแจ้งเตือน',url:'/'+u.role}),Date.now());return json({ok:true})}
 fail('ไม่พบเส้นทาง',404);
 }catch(e){if(!res.headersSent)json({error:e.status?e.message:'ระบบไม่สามารถดำเนินการได้'},e.status||500);if(!e.status)console.error(e.message)}
}
let running=false;
async function worker(){if(running)return;running=true;try{
 for(const j of await all("SELECT j.*,s.data AS sub FROM jobs j JOIN subscriptions s ON s.id=j.device AND j.user=s.user WHERE state='queued' AND due<=? ORDER BY due LIMIT 16",Date.now())){
 let code;try{code=await deliver(JSON.parse(j.sub),JSON.parse(j.payload),keys,process.env.VAPID_SUBJECT||'mailto:owner@example.com')}catch{code=0}
 await run('INSERT INTO notification_logs(job,result,at) VALUES(?,?,?)',j.id,String(code),Date.now());
 if([404,410].includes(code)){await run('DELETE FROM subscriptions WHERE id=?',j.device);continue}
 const retry=(!code||code===429||code>=500)&&j.attempt<5;await run('UPDATE jobs SET state=?,attempt=attempt+1,due=? WHERE id=?',code>=200&&code<300?'sent':retry?'queued':'failed',Date.now()+30000*2**j.attempt,j.id)
 }
 }finally{running=false}}
if(!(process.env.NODE_ENV==='test'&&process.env.OZZI_TEST_NO_DELIVERY==='1'))setInterval(()=>worker().catch(e=>console.error(e.message)),2000).unref();
const server=tls?https.createServer({cert:readFileSync(process.env.TLS_CERT),key:readFileSync(process.env.TLS_KEY)},handler):http.createServer(handler);
server.listen(Number(process.env.PORT||3033),process.env.HOST||'127.0.0.1',()=>console.log('OZZI listening on '+server.address().port+' | credentials: '+dir+'/demo-accounts.txt'));

