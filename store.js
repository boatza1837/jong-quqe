import {createClient} from '@libsql/client';
import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomBytes,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {settings,staffDefaults,samples} from './seed.js';
import {createKeys} from './push.js';

const remote=Boolean(process.env.TURSO_DATABASE_URL);
if(process.env.VERCEL&&!remote)throw Error('TURSO_DATABASE_URL is required on Vercel to keep booking data persistent');
if(remote&&!process.env.TURSO_AUTH_TOKEN)throw Error('TURSO_AUTH_TOKEN is required when TURSO_DATABASE_URL is set');
export const dir=process.env.DATA_DIR||(process.env.VERCEL?join(tmpdir(),'ozzi-barber'):'data');
if(!remote)mkdirSync(dir,{recursive:true});
export const db=createClient({
 url:remote?process.env.TURSO_DATABASE_URL:pathToFileURL(resolve(join(dir,'ozzi.sqlite'))).href,
 authToken:remote?process.env.TURSO_AUTH_TOKEN:undefined,
 intMode:'number'
});

const scope=new AsyncLocalStorage();
const executor=()=>scope.getStore()||db;
const statement=(sql,args)=>({sql,args});
export async function one(sql,...args){return (await executor().execute(statement(sql,args))).rows[0]}
export async function all(sql,...args){return (await executor().execute(statement(sql,args))).rows}
export async function run(sql,...args){return executor().execute(statement(sql,args))}
export async function tx(fn){
 const transaction=await db.transaction('write');
 try{return await scope.run(transaction,async()=>{const value=await fn();await transaction.commit();return value})}
 catch(error){try{await transaction.rollback()}catch{}throw error}
}

let migration=readFileSync(new URL('./db/001.sql',import.meta.url),'utf8');
if(remote)migration=migration.replace(/^PRAGMA journal_mode=WAL;\s*/i,'');
if(!(await db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'")).rows.length)await db.executeMultiple(migration);

export function fail(message,status=400){throw Object.assign(Error(message),{status})}
export const random=()=>randomBytes(32).toString('base64url');
export const digest=value=>createHash('sha256').update(value).digest('hex');
export function hash(value){const salt=random();return salt+'.'+scryptSync(value,salt,64).toString('hex')}
export function verify(value,stored){const [salt,encoded]=stored.split('.');return Boolean(encoded)&&timingSafeEqual(Buffer.from(encoded,'hex'),scryptSync(value,salt,64))}

if(!await one('SELECT id FROM settings'))await tx(async()=>{
 await run('INSERT INTO settings VALUES(1,?)',JSON.stringify(settings));
 const credentials=[];
 for(const [login,name,role,passwordEnv] of [['owner','เจ้าของร้าน','admin','OWNER_PASSWORD'],['barber1','ช่างบอส','staff','BARBER1_PASSWORD'],['barber2','ช่างนัท','staff','BARBER2_PASSWORD']]){
  const configured=process.env[passwordEnv],password=configured&&configured.length>=8?configured:random().slice(0,16);
  credentials.push(login+'  '+password);
  await run('INSERT INTO users(login,hash,role,data) VALUES(?,?,?,?)',login,hash(password),role,JSON.stringify({...staffDefaults,name,allPush:role==='admin'}));
 }
 for(const [index,service] of samples.entries())await run('INSERT INTO services(data) VALUES(?)',JSON.stringify({...service,active:true,staff:[2,3],photo:'',sort:index+1}));
 await run('INSERT INTO secrets VALUES(?,?)','vapid',JSON.stringify(createKeys()));
 if(!remote)writeFileSync(join(dir,'demo-accounts.txt'),credentials.join('\n'),{mode:0o600});
});

export const keys=JSON.parse((await one("SELECT value FROM secrets WHERE name='vapid'")).value);
const oldSettings=JSON.parse((await one('SELECT data FROM settings')).data);
if(oldSettings.branch==='สาขา 3'){
 const updated={...oldSettings,branch:'สาขาเคหะ'};
 if(oldSettings.open==='10:00'&&oldSettings.close==='21:00'){
  updated.close='20:00';
  if(oldSettings.slots===Array.from({length:11},(_,i)=>(10+i)+':00').join(', '))updated.slots=Array.from({length:10},(_,i)=>(10+i)+':00').join(', ');
 }
 await run('UPDATE settings SET data=? WHERE id=1',JSON.stringify(updated));
}
export const unpack=row=>row&&({...JSON.parse(row.data),id:Number(row.id)});
export const config=async()=>({customerTypeStep:true,...JSON.parse((await one('SELECT data FROM settings')).data)});
export const users=async()=>(await all('SELECT id,login,role,data FROM users')).map(row=>({...unpack(row),login:row.login,role:row.role}));
export const services=async()=>(await all('SELECT * FROM services')).map(unpack).sort((a,b)=>a.sort-b.sort);
export const rules=async()=>(await all('SELECT * FROM rules ORDER BY id')).map(unpack);
export const mins=time=>/^([01]\d|2[0-3]):[0-5]\d$/.test(time)?Number(time.slice(0,2))*60+Number(time.slice(3)):NaN;
export const clock=value=>String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
export const bkk=(time=Date.now())=>new Date(time+7*3600000).toISOString().slice(0,16);
export const addDay=(day,amount)=>new Date(Date.parse(day+'T00:00:00Z')+amount*86400000).toISOString().slice(0,10);
export const dayOK=day=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&addDay(day,0)===day;
export const slots=value=>value.split(',').map(item=>item.trim()).filter(Boolean);
export const overlap=(a,b,c,d)=>a<d&&b>c;
export const book=row=>row&&({...unpack(row),staff:Number(row.staff),day:row.day,time:clock(Number(row.start)),status:row.status});
export const bookings=async()=>(await all('SELECT * FROM bookings ORDER BY day,start')).map(book);
export function online(settingsValue,now){return settingsValue.online&&(!settingsValue.pausedUntil||now>=settingsValue.pausedUntil)}

export async function availability(service,barber,day,walk=false,exclude=0,now=bkk(),snapshot){
 const [shop,allRules,busy]=snapshot||await Promise.all([
  config(),rules(),all("SELECT start,finish FROM bookings WHERE staff=? AND day=? AND id<>? AND status NOT IN ('cancelled','no_show')",barber.id,day,exclude)
 ]);
 const today=now.slice(0,10);
 if(!dayOK(day)||day<today||(!walk&&day>addDay(today,shop.advance)))fail('วันที่อยู่นอกช่วงจอง');
 const items=allRules.filter(rule=>rule.days.includes(day)&&(!rule.staff||rule.staff===barber.id));
 const shifts=items.filter(rule=>rule.kind==='hours').sort((a,b)=>Number(!!a.staff)-Number(!!b.staff));
 const shopShift=shifts.filter(rule=>!rule.staff).at(-1)||shop,barberShift=shifts.filter(rule=>rule.staff).at(-1)||barber;
 const times=items.filter(rule=>rule.slots).sort((a,b)=>Number(!!a.staff)-Number(!!b.staff)).at(-1)?.slots||barber.slots||shop.slots;
 const weekday=new Date(day+'T00:00Z').getUTCDay();
 return slots(times).map(time=>{
  const start=mins(time),end=start+service.duration,blockedEnd=end+shop.gap;
  let reason='';
  if(!barber.active||!service.active||!service.staff.includes(barber.id))reason='งดบริการ';
  else if(!walk&&!online(shop,now))reason='ร้านปิด';
  else if(!walk&&!barber.online)reason='ช่างปิดรับจอง';
  else if(day===today&&time<=now.slice(11))reason='ผ่านแล้ว';
  else if(slots(shop.weekly).includes(String(weekday))||items.some(rule=>rule.kind==='closed'&&!rule.staff))reason='ร้านปิด';
  else if(slots(barber.weekly).includes(String(weekday))||items.some(rule=>rule.kind==='closed'&&rule.staff===barber.id))reason='ช่างหยุด';
  else if([shopShift,barberShift].some(value=>start<mins(value.open)||end>mins(value.close)))reason='นอกเวลาทำการ';
  else if(items.some(rule=>(rule.kind==='block'||(!walk&&rule.kind==='pause'))&&overlap(start,blockedEnd,mins(rule.open),mins(rule.close))))reason='ปิดช่วงเวลา';
  else if(barber.breakStart&&overlap(start,blockedEnd,mins(barber.breakStart),mins(barber.breakEnd)))reason='ช่างพัก';
  else if(busy.some(value=>overlap(start,blockedEnd,Number(value.start),Number(value.finish))))reason='คิวเต็ม';
  return {time,reason};
 });
}

export async function notify(event,staff,payload,due=Date.now()){
 for(const user of (await users()).filter(user=>user.active&&(user.id===staff||(user.role==='admin'&&user.allPush)))){
  for(const device of await all('SELECT id FROM subscriptions WHERE user=?',user.id)){
   await run('INSERT OR IGNORE INTO jobs(event,user,device,payload,due) VALUES(?,?,?,?,?)',event+'-'+device.id,user.id,device.id,JSON.stringify({...payload,url:(user.role==='admin'?'/admin':'/staff')+(payload.booking?'#q'+payload.booking:'')}),due);
  }
 }
}
export const audit=(user,action,detail)=>run('INSERT INTO audit_logs(actor,action,detail,at) VALUES(?,?,?,?)',user?.id||null,action,JSON.stringify(detail),Date.now());
export async function reminder(id,staff,day,time){
 await run("DELETE FROM jobs WHERE event LIKE ? AND state='queued'",'remind:'+id+':%');
 const due=Date.parse(day+'T'+time+':00+07:00')-600000;
 if(due>Date.now())await notify('remind:'+id+':'+due,staff,{title:'ใกล้ถึงคิว',body:'อีก 10 นาที เริ่มบริการเวลา '+time,booking:id},due);
}
export async function autoSlots(service,day){
 const times=new Set(),reasons=[];
 const [shop,allRules,staff,busy]=await Promise.all([config(),rules(),users(),all("SELECT staff,start,finish FROM bookings WHERE day=? AND status NOT IN ('cancelled','no_show')",day)]);
 const barbers=staff.filter(value=>value.role==='staff'&&value.active&&value.online&&service.staff.includes(value.id));
 for(const barber of barbers)for(const slot of await availability(service,barber,day,false,0,bkk(),[shop,allRules,busy.filter(row=>Number(row.staff)===barber.id)])){if(!slot.reason)times.add(slot.time);else reasons.push(slot.reason)}
 if(!times.size)return [{time:'',reason:!barbers.length?'ไม่มีช่างที่พร้อมรับบริการ':reasons.includes('ร้านปิด')?'ร้านปิด':reasons.includes('ปิดรับจอง')?'ปิดรับจอง':reasons[0]||'ไม่มีเวลาว่างในวันที่เลือก'}];
 return [...times].sort().map(time=>({time,reason:''}));
}

export async function reserve(payload,actor){return tx(async()=>{
 const service=(await services()).find(value=>value.id===Number(payload.service));
 if(!service)fail('กรุณาเลือกบริการ');
 let barber;
 if(!actor&&payload.customerType==='new'){
  for(const candidate of (await users()).filter(value=>value.role==='staff'&&value.active&&value.online&&service.staff.includes(value.id))){
   if((await availability(service,candidate,payload.day)).some(slot=>slot.time===payload.time&&!slot.reason)){barber=candidate;break}
  }
  if(!barber)fail('รอบเวลานี้เต็มแล้ว กรุณาเลือกเวลาใหม่',409);
 }else barber=(await users()).find(value=>value.role==='staff'&&value.id===Number(payload.staff));
 if(!barber)fail('กรุณาเลือกบริการและช่าง');
 if(actor&&actor.role!=='admin'&&(!actor.walkin||actor.id!==barber.id))fail('ไม่มีสิทธิ์',403);
 const chosen=(await availability(service,barber,payload.day,Boolean(actor))).find(slot=>slot.time===payload.time);
 if(!chosen||chosen.reason)fail(chosen?.reason||'รอบเวลาไม่ถูกต้อง',409);
 if(typeof payload.name!=='string'||!payload.name.trim()||payload.name.length>100||!/^0\d{9}$/.test(payload.phone))fail('กรุณาตรวจสอบชื่อและเบอร์โทร');
 if(payload.note!==undefined&&(typeof payload.note!=='string'||payload.note.length>500))fail('หมายเหตุต้องไม่เกิน 500 ตัวอักษร');
 const shop=await config(),data={customerType:actor?'walkin':payload.customerType||'returning',note:(payload.note||'').trim(),name:payload.name.trim(),phone:payload.phone,service:service.id,serviceName:service.name,price:service.price,duration:service.duration,barber:barber.name,walkin:Boolean(actor)};
 const token=random(),start=mins(payload.time),status=shop.manual&&!actor?'pending':'confirmed';
 const result=await run('INSERT INTO bookings(token,staff,day,start,finish,status,data) VALUES(?,?,?,?,?,?,?)',digest(token),barber.id,payload.day,start,start+service.duration+shop.gap,status,JSON.stringify(data));
 const id=Number(result.lastInsertRowid);
 await notify('new:'+id,barber.id,{title:'มีลูกค้าจองคิวใหม่!',body:data.name+' · '+service.name+' · '+payload.day+' '+payload.time,booking:id});
 await reminder(id,barber.id,payload.day,payload.time);await audit(actor,'จองคิว',{id});return {id,token};
});}
