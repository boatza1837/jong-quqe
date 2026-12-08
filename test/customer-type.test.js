import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('customer type, automatic assignment and required contact details',async()=>{
 process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'ozzi-types-'));
 const {reserve,services,autoSlots,bookings,bkk,addDay,db}=await import('../store.js');
 try{
 const s=services()[0],day=addDay(bkk().slice(0,10),1),p={name:'Test',phone:'0812345678',day,time:'11:00',service:s.id,customerType:'new',note:'ขอทรงเดิม'};
 assert.throws(()=>reserve({...p,phone:'081234567'}));
 reserve(p);reserve(p);let bs=bookings();assert.notEqual(bs[0].staff,bs[1].staff);assert.equal(bs[0].note,p.note);
 assert.ok(!autoSlots(s,day).some(x=>x.time===p.time));assert.throws(()=>reserve(p));
 const preferred=s.staff[1];reserve({...p,time:'13:00',customerType:'returning',staff:preferred});bs=bookings();assert.equal(bs.at(-1).staff,preferred);
 }finally{db.close()}
});

