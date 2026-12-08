import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {settings,staffDefaults,samples} from './seed.js';
import {createKeys} from './push.js';
export const dir=process.env.DATA_DIR||'data';mkdirSync(dir,{recursive:true});
export const db=new DatabaseSync(join(dir,'ozzi.sqlite'));db.exec(readFileSync(new URL('./db/001.sql',import.meta.url),'utf8'));
export const one=(q,...v)=>db.prepare(q).get(...v), all=(q,...v)=>db.prepare(q).all(...v), run=(q,...v)=>db.prepare(q).run(...v);
export function tx(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}
export function fail(msg,status=400){throw Object.assign(Error(msg),{status})}
export const random=()=>randomBytes(32).toString('base64url');
export const digest=s=>createHash('sha256').update(s).digest('hex');
export function hash(s){const salt=random();return salt+'.'+scryptSync(s,salt,64).toString('hex')}
export function verify(s,h){const [salt,val]=h.split('.');return timingSafeEqual(Buffer.from(val,'hex'),scryptSync(s,salt,64))}
if(!one('SELECT id FROM settings'))tx(()=>{
 run('INSERT INTO settings VALUES(1,?)',JSON.stringify(settings));const credentials=[];
 for(const [login,name,role] of [['owner','เจ้าของร้าน','admin'],['barber1','ช่างบอส','staff'],['barber2','ช่างนัท','staff']]){
 const password=random().slice(0,16);credentials.push(login+'  '+password);run('INSERT INTO users(login,hash,role,data) VALUES(?,?,?,?)',login,hash(password),role,JSON.stringify({...staffDefaults,name,allPush:role==='admin'}))}
 samples.forEach((s,i)=>run('INSERT INTO services(data) VALUES(?)',JSON.stringify({...s,active:true,staff:[2,3],photo:'',sort:i+1})));
 run('INSERT INTO secrets VALUES(?,?)','vapid',JSON.stringify(createKeys()));writeFileSync(join(dir,'demo-accounts.txt'),credentials.join('\n'),{mode:0o600});
});
export const keys=JSON.parse(one("SELECT value FROM secrets WHERE name='vapid'").value);
export const unpack=r=>r&&({...JSON.parse(r.data),id:r.id});
export const config=()=>JSON.parse(one('SELECT data FROM settings').data);
export const users=()=>all('SELECT id,login,role,data FROM users').map(r=>({...unpack(r),login:r.login,role:r.role}));
export const services=()=>all('SELECT * FROM services').map(unpack).sort((a,b)=>a.sort-b.sort);
export const rules=()=>all('SELECT * FROM rules ORDER BY id').map(unpack);
export const mins=t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t)?Number(t.slice(0,2))*60+Number(t.slice(3)):NaN;
export const clock=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
export const bkk=(t=Date.now())=>new Date(t+7*3600000).toISOString().slice(0,16);
export const addDay=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const dayOK=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&addDay(d,0)===d;
export const slots=s=>s.split(',').map(x=>x.trim()).filter(Boolean);
export const overlap=(a,b,c,d)=>a<d&&b>c;
export const book=r=>r&&({...unpack(r),staff:r.staff,day:r.day,time:clock(r.start),status:r.status});
export const bookings=()=>all('SELECT * FROM bookings ORDER BY day,start').map(book);
export function online(c,now){return c.online&&(!c.pausedUntil||now>=c.pausedUntil)}
export function availability(s,h,d,walk=false,exclude=0,now=bkk()){
 const c=config(),today=now.slice(0,10);if(!dayOK(d)||d<today||(!walk&&d>addDay(today,c.advance)))fail('วันที่อยู่นอกช่วงจอง');
 const items=rules().filter(r=>r.days.includes(d)&&(!r.staff||r.staff===h.id));
 const shift=items.filter(r=>r.kind==='hours').sort((a,b)=>Number(!!a.staff)-Number(!!b.staff));
 const shopShift=shift.filter(r=>!r.staff).at(-1)||c,barberShift=shift.filter(r=>r.staff).at(-1)||h;
 const times=items.filter(r=>r.slots).sort((a,b)=>Number(!!a.staff)-Number(!!b.staff)).at(-1)?.slots||h.slots||c.slots;
 const weekday=new Date(d+'T00:00Z').getUTCDay();
 const busy=all("SELECT start,finish FROM bookings WHERE staff=? AND day=? AND id<>? AND status NOT IN ('cancelled','no_show')",h.id,d,exclude);
 return slots(times).map(time=>{
 const a=mins(time),end=a+s.duration,b=end+c.gap;
 let reason='';
 if(!h.active||!s.active||!s.staff.includes(h.id))reason='งดบริการ';
 else if(!walk&&(!online(c,now)||!h.online))reason='ปิดรับจอง';
 else if(d===today&&time<=now.slice(11))reason='ผ่านแล้ว';
 else if([c,h].some(x=>slots(x.weekly).includes(String(weekday)))||items.some(r=>r.kind==='closed'))reason='วันหยุด';
 else if([shopShift,barberShift].some(x=>a<mins(x.open)||end>mins(x.close)))reason='นอกเวลาทำการ';
 else if(items.some(r=>(r.kind==='block'||(!walk&&r.kind==='pause'))&&overlap(a,b,mins(r.open),mins(r.close))))reason='ปิดช่วงเวลา';
 else if(h.breakStart&&overlap(a,b,mins(h.breakStart),mins(h.breakEnd)))reason='ช่างพัก';
 else if(busy.some(x=>overlap(a,b,x.start,x.finish)))reason='คิวเต็ม';
 return {time,reason};
 });
}
export function notify(event,staff,payload,due=Date.now()){
 for(const u of users().filter(u=>u.active&&(u.id===staff||(u.role==='admin'&&u.allPush))))
 for(const dev of all('SELECT id FROM subscriptions WHERE user=?',u.id))
 run('INSERT OR IGNORE INTO jobs(event,user,device,payload,due) VALUES(?,?,?,?,?)',event+'-'+dev.id,u.id,dev.id,JSON.stringify({...payload,url:(u.role==='admin'?'/admin':'/staff')+(payload.booking?'#q'+payload.booking:'')}),due);
}
export const audit=(u,action,detail)=>run('INSERT INTO audit_logs(actor,action,detail,at) VALUES(?,?,?,?)',u?.id||null,action,JSON.stringify(detail),Date.now());
export function reminder(id,staff,day,time){
 run("DELETE FROM jobs WHERE event LIKE ? AND state='queued'",'remind:'+id+':%');
 const due=Date.parse(day+'T'+time+':00+07:00')-600000;if(due>Date.now())notify('remind:'+id+':'+due,staff,{title:'ใกล้ถึงคิว',body:'อีก 10 นาที เริ่มบริการเวลา '+time,booking:id},due);
}
export function autoSlots(service,day){
 const times=new Set();
 for(const barber of users().filter(h=>h.role==='staff'&&h.active&&h.online&&service.staff.includes(h.id))){
 for(const slot of availability(service,barber,day))if(!slot.reason)times.add(slot.time);
 }
 return [...times].sort().map(time=>({time,reason:''}));
}
export function reserve(p,actor){
 return tx(()=>{
 const s=services().find(x=>x.id===Number(p.service));let h;
 if(!s)fail('กรุณาเลือกบริการ');
 if(!actor&&p.customerType==='new'){
 h=users().filter(x=>x.role==='staff'&&x.active&&x.online&&s.staff.includes(x.id)).find(x=>availability(s,x,p.day).some(t=>t.time===p.time&&!t.reason));
 if(!h)fail('รอบเวลานี้เต็มแล้ว กรุณาเลือกเวลาใหม่',409);
 }else h=users().find(x=>x.role==='staff'&&x.id===Number(p.staff));
 if(!s||!h)fail('กรุณาเลือกบริการและช่าง');
 if(actor&&actor.role!=='admin'&&(!actor.walkin||actor.id!==h.id))fail('ไม่มีสิทธิ์',403);
 const slot=availability(s,h,p.day,!!actor).find(x=>x.time===p.time);if(!slot||slot.reason)fail(slot?.reason||'รอบเวลาไม่ถูกต้อง',409);
 if(typeof p.name!=='string'||!p.name.trim()||p.name.length>100||!/^0\d{9}$/.test(p.phone))fail('กรุณาตรวจสอบชื่อและเบอร์โทร');
 if(p.note!==undefined&&(typeof p.note!=='string'||p.note.length>500))fail('หมายเหตุต้องไม่เกิน 500 ตัวอักษร');
 const data={customerType:actor?'walkin':p.customerType||'returning',note:(p.note||'').trim(),name:p.name.trim(),phone:p.phone,service:s.id,serviceName:s.name,price:s.price,duration:s.duration,barber:h.name,walkin:!!actor};
 const token=random(),a=mins(p.time),status=config().manual&&!actor?'pending':'confirmed';
 const id=Number(run('INSERT INTO bookings(token,staff,day,start,finish,status,data) VALUES(?,?,?,?,?,?,?)',digest(token),h.id,p.day,a,a+s.duration+config().gap,status,JSON.stringify(data)).lastInsertRowid);
 notify('new:'+id,h.id,{title:'มีลูกค้าจองคิวใหม่!',body:data.name+' · '+s.name+' · '+p.day+' '+p.time,booking:id});reminder(id,h.id,p.day,p.time);audit(actor,'จองคิว',{id});return {id,token};
 });
}
