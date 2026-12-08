import {all,one,run,tx,config,services,users,bookings,notify,audit,reminder,availability,mins,slots,dayOK,fail,hash,random,overlap,bkk} from './store.js';
import {settings,staffDefaults} from './seed.js';
const check=(ok,msg)=>{if(!ok)fail(msg)};
function clean(p,base){
 const o={};for(const [k,v] of Object.entries(base)){
 const x=p[k]??v;
 if(typeof v==='boolean')check(typeof x==='boolean','ค่าตัวเลือกไม่ถูกต้อง');
 if(typeof v==='number')check(Number.isSafeInteger(x)&&x>=0&&x<=1000000,'ตัวเลขไม่ถูกต้อง');
 if(typeof v==='string')check(typeof x==='string'&&x.length<=2000,'ข้อความยาวเกินไป');
 o[k]=x;
 }
 for(const k of ['photo','logo','gallery','lineUrl'])if(o[k])check(/^https:\/\//i.test(o[k])||k!=='lineUrl'&&/^\/[\w./-]+$/.test(o[k]),'URL รูปแบบไม่ถูกต้อง');
 if('open' in o)check(mins(o.open)<mins(o.close),'ตรวจสอบเวลาเปิดและปิด');
 if('weekly'in o)check(slots(o.weekly).every(x=>/^[0-6]$/.test(x)),'วันประจำสัปดาห์ต้องเป็น 0–6');
 if('slots'in o)check(slots(o.slots).every(t=>Number.isFinite(mins(t)))&&new Set(slots(o.slots)).size===slots(o.slots).length,'ตรวจสอบรอบเวลา');
 if('name'in o)check(o.name.trim(),'กรุณากรอกชื่อ');
 return o;
}
function scheduleConflicts(previous,next,staff,reviewed=[]){
 if(!previous)return [];
 const blocked=(hours,b)=>{
 const weekday=String(new Date(b.day+'T00:00Z').getUTCDay()),start=mins(b.time),end=start+b.duration;
 return slots(hours.weekly).includes(weekday)||start<mins(hours.open)||end>mins(hours.close)||(hours.breakStart&&overlap(start,end,mins(hours.breakStart),mins(hours.breakEnd)));
 };
 const conflicts=bookings().filter(b=>(!staff||b.staff===staff)&&b.day>=bkk().slice(0,10)&&!['done','no_show','cancelled'].includes(b.status)&&!blocked(previous,b)&&blocked(next,b));
 return conflicts.some(b=>!reviewed.includes(b.id))?conflicts:[];
}
export function manage(kind,p,u){
 return tx(()=>{
 let id=Number(p.id)||0;
 if(kind==='settings'){
 const o=clean(p,settings);check(slots(o.slots).length&&o.advance<=90&&o.gap<=180,'ตรวจสอบรอบเวลาและช่วงจอง');check(!o.pausedUntil||/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(o.pausedUntil),'ตรวจสอบเวลาที่จะเปิดรับจอง');const impacted=scheduleConflicts(config(),o,0,p.reviewed);if(impacted.length)return {affected:impacted};run('UPDATE settings SET data=?',JSON.stringify(o));
 }else if(kind==='service'){
 if(p.remove){run('DELETE FROM services WHERE id=?',id)}else{
 const o=clean(p,{name:'',description:'',price:0,duration:60,sort:1,photo:'',active:true});check(o.duration>0&&o.duration<=720,'ระยะเวลาต้องอยู่ในช่วง 1–720 นาที');check(Array.isArray(p.staff)&&p.staff.every(n=>users().some(h=>h.id===n&&h.role==='staff')),'รายชื่อช่างไม่ถูกต้อง');o.staff=[...new Set(p.staff)];
 if(id)run('UPDATE services SET data=? WHERE id=?',JSON.stringify(o),id);else id=Number(run('INSERT INTO services(data) VALUES(?)',JSON.stringify(o)).lastInsertRowid);
 }
 }else if(kind==='staff'){
 const o=clean(p,staffDefaults);check((!o.breakStart&&!o.breakEnd)||mins(o.breakStart)<mins(o.breakEnd),'ตรวจสอบเวลาพัก');
 check(typeof p.login==='string'&&/^[\w.-]{2,60}$/.test(p.login),'ตรวจสอบชื่อผู้ใช้');
 if(!id||p.password)check(typeof p.password==='string'&&p.password.length>=8&&p.password.length<=128,'รหัสผ่านต้องมี 8–128 ตัว');
 if(one('SELECT id FROM users WHERE login=? AND id<>?',p.login,id))fail('ชื่อผู้ใช้ซ้ำ');
 if(id){const impacted=scheduleConflicts(users().find(x=>x.id===id),o,id,p.reviewed);if(impacted.length)return {affected:impacted};check(users().some(x=>x.id===id&&x.role==='staff'),'ไม่พบช่าง');run('UPDATE users SET login=?,data=? WHERE id=?',p.login,JSON.stringify(o),id);if(p.password)run('UPDATE users SET hash=? WHERE id=?',hash(p.password),id);if(p.password||!o.active)run('DELETE FROM sessions WHERE user=?',id)}
 else id=Number(run("INSERT INTO users(login,hash,role,data) VALUES(?,?,'staff',?)",p.login,hash(p.password),JSON.stringify(o)).lastInsertRowid);
 if(Array.isArray(p.services))for(const s of services()){s.staff=s.staff.filter(n=>n!==id);if(p.services.includes(s.id))s.staff.push(id);run('UPDATE services SET data=? WHERE id=?',JSON.stringify(s),s.id)}
 notify('profile:'+random(),id,{title:'ตารางงานอัปเดต',body:'ตรวจสอบข้อมูลการทำงานล่าสุด'});
 }else if(kind==='rule'){
 if(p.remove){const r=one('SELECT data FROM rules WHERE id=?',id);if(r){const old=JSON.parse(r.data);run('DELETE FROM rules WHERE id=?',id);scheduleNotify(old.staff,old.days)}}else{
 check(Array.isArray(p.days)&&p.days.length>0&&p.days.length<=366&&p.days.every(dayOK),'เลือกวันที่');check(['closed','hours','block','pause'].includes(p.kind),'ประเภทไม่ถูกต้อง');
 const o=clean(p,{staff:0,kind:'closed',open:'10:00',close:'21:00',slots:'',reason:''});o.days=[...new Set(p.days)];check(!o.staff||users().some(h=>h.role==='staff'&&h.id===o.staff),'ไม่พบช่าง');
 const affected=bookings().filter(b=>!['done','cancelled','no_show'].includes(b.status)&&o.days.includes(b.day)&&(!o.staff||o.staff===b.staff)&&(o.kind==='closed'||o.kind==='block'&&overlap(mins(b.time),mins(b.time)+b.duration,mins(o.open),mins(o.close))||o.kind==='hours'&&(mins(b.time)<mins(o.open)||mins(b.time)+b.duration>mins(o.close))));
 if(affected.length&&affected.some(b=>!p.reviewed?.includes(b.id)))return {affected};
 run('INSERT INTO rules(data) VALUES(?)',JSON.stringify(o));scheduleNotify(o.staff,o.days);
 }
 }else if(kind==='ownerPush'){run("UPDATE users SET data=json_set(data,'$.allPush',json(?)) WHERE id=?",JSON.stringify(!!p.enabled),u.id)}
 else fail('ไม่พบรายการ',404);
 audit(u,kind,{id,at:bkk(),changes:Object.fromEntries(Object.entries(p).filter(([key])=>key!=='password'))});return {ok:true,id};
 });
}
function scheduleNotify(staff,days){for(const h of users().filter(u=>u.role==='staff'&&(!staff||u.id===staff)))notify('schedule:'+random(),h.id,{title:'ตารางงานเปลี่ยนแปลง',body:days.join(', ').slice(0,120)})}
export function updateBooking(p,u){
 return tx(()=>{
 const b=bookings().find(x=>x.id===Number(p.id));if(!b)fail('ไม่พบคิว',404);
 if(u.role!=='admin'&&u.id!==b.staff)fail('ไม่มีสิทธิ์',403);
 const terminal=['cancelled','no_show','done'];if(terminal.includes(b.status))fail('คิวนี้ปิดแล้ว');
 if(p.move){
 if(u.role!=='admin')fail('ไม่มีสิทธิ์',403);const h=users().find(x=>x.role==='staff'&&x.id===Number(p.staff));const s=services().find(x=>x.id===b.service);
 if(!h||!s)fail('ไม่พบช่างหรือบริการ');
 const opt=availability({...s,duration:b.duration},h,p.day,true,b.id).find(x=>x.time===p.time);if(!opt||opt.reason)fail(opt?.reason||'รอบเวลาไม่ถูกต้อง');
 b.barber=h.name;run("UPDATE bookings SET staff=?,day=?,start=?,finish=?,data=json_set(data,'$.barber',?) WHERE id=?",h.id,p.day,mins(p.time),mins(p.time)+b.duration+config().gap,h.name,b.id);
 for(const n of new Set([b.staff,h.id]))notify('move:'+random(),n,{title:'มีการเลื่อนคิวหรือย้ายช่าง',body:p.day+' '+p.time,booking:b.id});reminder(b.id,h.id,p.day,p.time);
 }else{
 const allowed={pending:['confirmed'],confirmed:['ack','arrived','no_show'],ack:['arrived','no_show'],arrived:['started'],started:['done']};
 if(p.status==='cancelled'){if(u.role!=='admin'&&!u.cancel)fail('ไม่มีสิทธิ์',403);check(typeof p.reason==='string'&&p.reason.trim()&&p.reason.length<=500,'กรุณาระบุเหตุผลยกเลิก')}
 else check(allowed[b.status]?.includes(p.status),'สถานะไม่ถูกต้อง');
 run("UPDATE bookings SET status=?,data=json_set(data,'$.reason',?) WHERE id=?",p.status,p.reason||'',b.id);
 if(terminal.includes(p.status))run("DELETE FROM jobs WHERE event LIKE ? AND state='queued'",'remind:'+b.id+':%');
 if(p.status==='cancelled')notify('cancel:'+b.id,b.staff,{title:'ยกเลิกคิว',body:p.reason,booking:b.id});
 }
 audit(u,'แก้ไขคิว',{previous:b,change:p});return {ok:true};
 });
}
