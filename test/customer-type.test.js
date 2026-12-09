import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('customer type, automatic assignment and required contact details',async()=>{
 process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'ozzi-types-'));
 const {reserve,services,autoSlots,bookings,bkk,addDay,db}=await import('../store.js');
 try{
 const s=(await services())[0],day=addDay(bkk().slice(0,10),1),p={name:'Test',phone:'0812345678',day,time:'11:00',service:s.id,customerType:'new',note:'ขอทรงเดิม'};
 await assert.rejects(reserve({...p,phone:'081234567'}));
 await reserve(p);await reserve(p);let bs=await bookings();assert.notEqual(bs[0].staff,bs[1].staff);assert.equal(bs[0].note,p.note);
 assert.ok(!(await autoSlots(s,day)).some(x=>x.time===p.time));await assert.rejects(reserve(p));
 const preferred=s.staff[1];await reserve({...p,time:'13:00',customerType:'returning',staff:preferred});bs=await bookings();assert.equal(bs.at(-1).staff,preferred);
 }finally{db.close()}
});

