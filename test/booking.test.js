import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createECDH,randomBytes} from 'node:crypto';
test('OZZI HTTP + SQLite',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'ozzi-test-')),proc=spawn(process.execPath,['server.js'],{env:{...process.env,DATA_DIR:dir,OZZI_TEST_NO_DELIVERY:'1',NODE_ENV:'test',PORT:'0',HOST:'127.0.0.1'},stdio:['ignore','pipe','inherit']});
 t.after(()=>proc.kill());const [log]=await once(proc.stdout,'data');const port=log.toString().match(/listening on (\d+)/)[1],origin='http://127.0.0.1:'+port;
 async function req(route,body,cookie){const res=await fetch(origin+'/api/'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});return {status:res.status,body:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]}}
 const accounts=Object.fromEntries(readFileSync(join(dir,'demo-accounts.txt'),'utf8').trim().split('\n').map(l=>l.split(/\s+/)));
 async function login(login,role){const r=await req('login',{login,password:accounts[login],role});assert.equal(r.status,200);return r.cookie}
 const owner=await login('owner','admin'),staff=await login('barber1','staff'),other=await login('barber2','staff');
 const catalog=(await req('catalog')).body,day=catalog.dates[1],day2=catalog.dates[2],s=catalog.services[0],h=catalog.staff[0],db=new DatabaseSync(join(dir,'ozzi.sqlite'));
 t.after(()=>db.close());const panel=async(c=owner)=>(await req('panel',null,c)).body;
 const manage=(kind,value)=>req('manage',{kind,value},owner),q={name:'ทดสอบ',phone:'0812345678',day,time:'19:00',service:s.id,staff:h.id};
 const r=await Promise.all([req('book',q),req('book',q)]);const ok=r.find(x=>x.status===201);assert.ok(ok);
 await t.test('concurrent requests and 19:00 last start',()=>assert.deepEqual(r.map(x=>x.status).sort(),[201,409]));
 await t.test('database independently rejects overlapping intervals',()=>assert.throws(()=>db.prepare("INSERT INTO bookings(token,staff,day,start,finish,status,data) VALUES('duplicate',?,?,1141,1160,'confirmed','{}')").run(h.id,day),/overlap/));
 await t.test('private receipt / price snapshot',async()=>{assert.equal((await req('track',{token:'123'})).status,404);let rr=(await req('track',{token:ok.body.token})).body;assert.equal(rr.price,s.price);assert.equal(rr.name,q.name);assert.equal(rr.barber,h.name);assert.equal((await manage('service',{...s,price:400})).status,200);rr=(await req('track',{token:ok.body.token})).body;assert.equal(rr.price,s.price);assert.equal((await req('catalog')).body.services.find(x=>x.id===s.id).price,400)});
 await t.test('staff visibility, management role and cancellation rights',async()=>{assert.equal((await panel(staff)).bookings.length,1);assert.equal((await panel(other)).bookings.length,0);assert.equal((await req('manage',{kind:'service',value:{}},staff)).status,403);assert.equal((await req('update',{id:ok.body.id,status:'ack'},other)).status,403);assert.equal((await req('panel')).status,401)});
 await t.test('advance horizon and elapsed slots',async()=>{assert.equal((await req('book',{...q,day:'2099-01-01'})).status,400);assert.equal((await req('book',{...q,day:'2000-01-01'})).status,400);process.env.DATA_DIR=dir;const {availability}=await import('../store.js');const model=(await panel()).staff[0];assert.ok((await availability(s,model,day,false,0,day+'T20:01')).every(x=>x.reason))});
 await t.test('closure preview, preserve existing queue, delete holiday',async()=>{const rule={kind:'closed',staff:0,days:[day],open:'10:00',close:'21:00',reason:'หยุด'};const preview=await manage('rule',rule);assert.equal(preview.body.affected[0].id,ok.body.id);await manage('rule',{...rule,reviewed:[ok.body.id]});assert.equal((await req('book',{...q,time:'11:00'})).status,409);assert.equal((await req('track',{token:ok.body.token})).body.status,'confirmed');const id=(await panel()).rules.at(-1).id;await manage('rule',{id,remove:true})});
 await t.test('barber day off and break',async()=>{const original=(await panel()).staff[0];await manage('staff',{...original,breakStart:'12:00',breakEnd:'13:00'});assert.equal((await req('book',{...q,time:'12:00'})).status,409);await manage('rule',{kind:'closed',staff:h.id,days:[day2],open:'10:00',close:'21:00'});assert.equal((await req('book',{...q,day:day2})).status,409);assert.equal((await req('book',{...q,day:day2,staff:catalog.staff[1].id})).status,201)});
 await t.test('pause, walk-in, reopen and custom slots',async()=>{const c=(await panel()).settings;await manage('settings',{...c,online:false});assert.equal((await req('book',{...q,time:'10:00'})).status,409);assert.equal((await req('walk',{...q,time:'10:00'},staff)).status,201);await manage('settings',{...c,slots:'10:00, 11:00, 12:00, 14:30, 15:00, 17:00, 20:00'});assert.equal((await req('book',{...q,time:'14:30',service:catalog.services[1].id})).status,201);assert.equal((await req('book',{...q,time:'15:00'})).status,409)});
 await t.test('add and edit barber, move, cancel and notify only assigned device',async()=>{const p=await panel();const a=await manage('staff',{...p.staff[1],id:0,name:'ช่างใหม่',login:'barber3',password:'testpass123',services:[s.id]});assert.equal(a.status,200);let newStaff=(await panel()).staff.find(x=>x.id===a.body.id);await manage('staff',{...newStaff,name:'ช่างสาม'});assert.equal((await req('catalog')).body.staff.find(x=>x.id===newStaff.id).name,'ช่างสาม');
 const key=createECDH('prime256v1');key.generateKeys();const address=i=>({endpoint:'https://fcm.googleapis.com/fcm/send/ozzi-test-'+i,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}});
 for(const [i,c] of [staff,other].entries())assert.equal((await req('subscribe',address(i),c)).status,200);
 const n=await req('book',{...q,time:'17:00'});assert.equal(n.status,201);assert.deepEqual(db.prepare("SELECT user FROM jobs WHERE event LIKE ?").all('new:'+n.body.id+'-%').map(x=>x.user),[h.id]);assert.equal((await req('update',{id:n.body.id,move:true,day,time:'11:00',staff:catalog.staff[1].id},owner)).status,200);assert.equal((await req('update',{id:n.body.id,status:'cancelled',reason:'ทดสอบ'},owner)).status,200);assert.equal((await req('track',{token:n.body.token})).body.reason,'ทดสอบ');
 for(const [i,c] of [staff,other].entries())await req('unsubscribe',{endpoint:address(i).endpoint},c);
 });
 await t.test('PWA assets, real photo, manifests and page routes',async()=>{for(const k of ['/','/staff','/admin','/success','/booking','/panel.js','/app.js','/storefront.webp','/icon-192.png','/icon-512.png','/sw.js'])assert.equal((await fetch(origin+k)).status,200,k);for(const role of ['admin','staff'])assert.equal((await (await fetch(origin+'/'+role+'.webmanifest')).json()).start_url,'/'+role)});
});

