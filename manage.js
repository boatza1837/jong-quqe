import {one,run,tx,config,services,users,bookings,notify,audit,reminder,availability,mins,slots,dayOK,fail,hash,random,overlap,bkk} from './store.js';
import {settings,staffDefaults} from './seed.js';
const check=(ok,message)=>{if(!ok)fail(message)};
function clean(payload,base){
 const result={};
 for(const [key,defaultValue] of Object.entries(base)){
  const value=payload[key]??defaultValue;
  if(typeof defaultValue==='boolean')check(typeof value==='boolean','ค่าตัวเลือกไม่ถูกต้อง');
  if(typeof defaultValue==='number')check(Number.isSafeInteger(value)&&value>=0&&value<=1000000,'ตัวเลขไม่ถูกต้อง');
  if(typeof defaultValue==='string')check(typeof value==='string'&&value.length<=2000,'ข้อความยาวเกินไป');
  result[key]=value;
 }
 for(const key of ['photo','logo','gallery','lineUrl'])if(result[key])check(/^https:\/\//i.test(result[key])||key!=='lineUrl'&&/^\/[\w./-]+$/.test(result[key]),'URL รูปแบบไม่ถูกต้อง');
 if('open' in result)check(mins(result.open)<mins(result.close),'ตรวจสอบเวลาเปิดและปิด');
 if('weekly' in result)check(slots(result.weekly).every(value=>/^[0-6]$/.test(value)),'วันประจำสัปดาห์ต้องเป็น 0–6');
 if('slots' in result)check(slots(result.slots).every(time=>Number.isFinite(mins(time)))&&new Set(slots(result.slots)).size===slots(result.slots).length,'ตรวจสอบรอบเวลา');
 if('name' in result)check(result.name.trim(),'กรุณากรอกชื่อ');
 return result;
}
async function scheduleConflicts(previous,next,staff,reviewed=[]){
 if(!previous)return [];
 const blocked=(hours,booking)=>{
  const weekday=String(new Date(booking.day+'T00:00Z').getUTCDay()),start=mins(booking.time),end=start+booking.duration;
  return slots(hours.weekly).includes(weekday)||start<mins(hours.open)||end>mins(hours.close)||(hours.breakStart&&overlap(start,end,mins(hours.breakStart),mins(hours.breakEnd)));
 };
 const conflicts=(await bookings()).filter(booking=>(!staff||booking.staff===staff)&&booking.day>=bkk().slice(0,10)&&!['done','no_show','cancelled'].includes(booking.status)&&!blocked(previous,booking)&&blocked(next,booking));
 return conflicts.some(booking=>!reviewed.includes(booking.id))?conflicts:[];
}
async function scheduleNotify(staff,days){
 for(const barber of (await users()).filter(user=>user.role==='staff'&&(!staff||user.id===staff)))await notify('schedule:'+random(),barber.id,{title:'ตารางงานเปลี่ยนแปลง',body:days.join(', ').slice(0,120)});
}
export async function manage(kind,payload,user){return tx(async()=>{
 let id=Number(payload.id)||0;
 if(kind==='settings'){
  const value=clean(payload,{...settings,customerTypeStep:true});
  check(slots(value.slots).length&&value.advance<=90&&value.gap<=180,'ตรวจสอบรอบเวลาและช่วงจอง');
  check(!value.pausedUntil||/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value.pausedUntil),'ตรวจสอบเวลาที่จะเปิดรับจอง');
  const impacted=await scheduleConflicts(await config(),value,0,payload.reviewed);
  if(impacted.length)return {affected:impacted};
  await run('UPDATE settings SET data=?',JSON.stringify(value));
 }else if(kind==='service'){
  if(payload.remove)await run('DELETE FROM services WHERE id=?',id);
  else{
   const value=clean(payload,{name:'',description:'',price:0,duration:60,sort:1,photo:'',active:true}),allUsers=await users();
   check(value.duration>0&&value.duration<=720,'ระยะเวลาต้องอยู่ในช่วง 1–720 นาที');
   check(Array.isArray(payload.staff)&&payload.staff.every(staff=>allUsers.some(barber=>barber.id===staff&&barber.role==='staff')),'รายชื่อช่างไม่ถูกต้อง');
   value.staff=[...new Set(payload.staff)];
   if(id)await run('UPDATE services SET data=? WHERE id=?',JSON.stringify(value),id);
   else id=Number((await run('INSERT INTO services(data) VALUES(?)',JSON.stringify(value))).lastInsertRowid);
  }
 }else if(kind==='staff'){
  if(payload.remove){
   const existing=(await users()).find(value=>value.id===id&&value.role==='staff');
   check(existing,'ไม่พบช่าง');
   await run('UPDATE users SET data=? WHERE id=?',JSON.stringify({...existing,active:false,online:false}),id);
   await run('DELETE FROM sessions WHERE user=?',id);
   for(const service of await services())if(service.staff.includes(id))await run('UPDATE services SET data=? WHERE id=?',JSON.stringify({...service,staff:service.staff.filter(staff=>staff!==id)}),service.id);
   await audit(user,'staff_remove',{id});return {ok:true,id};
  }
  const value=clean(payload,staffDefaults),allUsers=await users();
  check((!value.breakStart&&!value.breakEnd)||mins(value.breakStart)<mins(value.breakEnd),'ตรวจสอบเวลาพัก');
  check(typeof payload.login==='string'&&/^[\w.-]{2,60}$/.test(payload.login),'ตรวจสอบชื่อผู้ใช้');
  if(!id||payload.password)check(typeof payload.password==='string'&&payload.password.length>=8&&payload.password.length<=128,'รหัสผ่านต้องมี 8–128 ตัว');
  if(await one('SELECT id FROM users WHERE login=? AND id<>?',payload.login,id))fail('ชื่อผู้ใช้ซ้ำ');
  if(id){
   const impacted=await scheduleConflicts(allUsers.find(value=>value.id===id),value,id,payload.reviewed);
   if(impacted.length)return {affected:impacted};
   check(allUsers.some(value=>value.id===id&&value.role==='staff'),'ไม่พบช่าง');
   await run('UPDATE users SET login=?,data=? WHERE id=?',payload.login,JSON.stringify(value),id);
   if(payload.password)await run('UPDATE users SET hash=? WHERE id=?',hash(payload.password),id);
   if(payload.password||!value.active)await run('DELETE FROM sessions WHERE user=?',id);
  }else id=Number((await run("INSERT INTO users(login,hash,role,data) VALUES(?,?,'staff',?)",payload.login,hash(payload.password),JSON.stringify(value))).lastInsertRowid);
  if(Array.isArray(payload.services))for(const service of await services()){
   service.staff=service.staff.filter(staff=>staff!==id);if(payload.services.includes(service.id))service.staff.push(id);
   await run('UPDATE services SET data=? WHERE id=?',JSON.stringify(service),service.id);
  }
  await notify('profile:'+random(),id,{title:'ตารางงานอัปเดต',body:'ตรวจสอบข้อมูลการทำงานล่าสุด'});
 }else if(kind==='rule'){
  if(payload.remove){
   const row=await one('SELECT data FROM rules WHERE id=?',id);
   if(row){const previous=JSON.parse(row.data);await run('DELETE FROM rules WHERE id=?',id);await scheduleNotify(previous.staff,previous.days)}
  }else{
   check(Array.isArray(payload.days)&&payload.days.length>0&&payload.days.length<=366&&payload.days.every(dayOK),'เลือกวันที่');
   check(['closed','hours','block','pause'].includes(payload.kind),'ประเภทไม่ถูกต้อง');
   const value=clean(payload,{staff:0,kind:'closed',open:'10:00',close:'21:00',slots:'',reason:''});
   value.days=[...new Set(payload.days)];
   check(!value.staff||(await users()).some(barber=>barber.role==='staff'&&barber.id===value.staff),'ไม่พบช่าง');
   const affected=(await bookings()).filter(booking=>!['done','cancelled','no_show'].includes(booking.status)&&value.days.includes(booking.day)&&(!value.staff||value.staff===booking.staff)&&(value.kind==='closed'||value.kind==='block'&&overlap(mins(booking.time),mins(booking.time)+booking.duration,mins(value.open),mins(value.close))||value.kind==='hours'&&(mins(booking.time)<mins(value.open)||mins(booking.time)+booking.duration>mins(value.close))));
   if(affected.length&&affected.some(booking=>!payload.reviewed?.includes(booking.id)))return {affected};
   if(!await one('SELECT id FROM rules WHERE data=?',JSON.stringify(value))){
    await run('INSERT INTO rules(data) VALUES(?)',JSON.stringify(value));await scheduleNotify(value.staff,value.days);
   }
  }
 }else if(kind==='ownerPush'){
  const current=(await users()).find(value=>value.id===user.id);current.allPush=Boolean(payload.enabled);
  await run('UPDATE users SET data=? WHERE id=?',JSON.stringify(Object.fromEntries(Object.entries(current).filter(([key])=>!['id','login','role'].includes(key)))),user.id);
 }else fail('ไม่พบรายการ',404);
 await audit(user,kind,{id,at:bkk(),changes:Object.fromEntries(Object.entries(payload).filter(([key])=>key!=='password'))});
 return {ok:true,id};
});}

export async function updateBooking(payload,user){return tx(async()=>{
 const booking=(await bookings()).find(value=>value.id===Number(payload.id));if(!booking)fail('ไม่พบคิว',404);
 if(user.role!=='admin'&&user.id!==booking.staff)fail('ไม่มีสิทธิ์',403);
 const terminal=['cancelled','no_show','done'];if(terminal.includes(booking.status))fail('คิวนี้ปิดแล้ว');
 if(payload.move){
  if(user.role!=='admin')fail('ไม่มีสิทธิ์',403);
  const barber=(await users()).find(value=>value.role==='staff'&&value.id===Number(payload.staff)),service=(await services()).find(value=>value.id===booking.service);
  if(!barber||!service)fail('ไม่พบช่างหรือบริการ');
  const selected=(await availability({...service,duration:booking.duration},barber,payload.day,true,booking.id)).find(value=>value.time===payload.time);
  if(!selected||selected.reason)fail(selected?.reason||'รอบเวลาไม่ถูกต้อง');
  const shop=await config();booking.barber=barber.name;
  const data={...booking,barber:barber.name};for(const key of ['id','staff','day','time','status'])delete data[key];
  await run('UPDATE bookings SET staff=?,day=?,start=?,finish=?,data=? WHERE id=?',barber.id,payload.day,mins(payload.time),mins(payload.time)+booking.duration+shop.gap,JSON.stringify(data),booking.id);
  for(const staff of new Set([booking.staff,barber.id]))await notify('move:'+random(),staff,{title:'มีการเลื่อนคิวหรือย้ายช่าง',body:payload.day+' '+payload.time,booking:booking.id});
  await reminder(booking.id,barber.id,payload.day,payload.time);
 }else{
  const allowed={pending:['confirmed'],confirmed:['ack','arrived','no_show'],ack:['arrived','no_show'],arrived:['started'],started:['done']};
  if(payload.status==='cancelled'){if(user.role!=='admin'&&!user.cancel)fail('ไม่มีสิทธิ์',403);check(typeof payload.reason==='string'&&payload.reason.trim()&&payload.reason.length<=500,'กรุณาระบุเหตุผลยกเลิก')}
  else check(allowed[booking.status]?.includes(payload.status),'สถานะไม่ถูกต้อง');
  const data={...booking,reason:payload.reason||''};for(const key of ['id','staff','day','time','status'])delete data[key];
  await run('UPDATE bookings SET status=?,data=? WHERE id=?',payload.status,JSON.stringify(data),booking.id);
  if(terminal.includes(payload.status))await run("DELETE FROM jobs WHERE event LIKE ? AND state='queued'",'remind:'+booking.id+':%');
  if(payload.status==='cancelled')await notify('cancel:'+booking.id,booking.staff,{title:'ยกเลิกคิว',body:payload.reason,booking:booking.id});
 }
 await audit(user,'แก้ไขคิว',{previous:booking,change:payload});return {ok:true};
});}
