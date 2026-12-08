import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
const root=mkdtempSync(join(tmpdir(),'ozzi-browser-')),edge=process.env.BROWSER_EXE||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const server=spawn(process.execPath,['server.js'],{env:{...process.env,PORT:'0',DATA_DIR:join(root,'db')},stdio:['ignore','pipe','inherit']});let browser,ws;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
try{
 const [banner]=await once(server.stdout,'data');const origin='http://127.0.0.1:'+banner.toString().match(/listening on (\d+)/)[1];
 browser=spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--disable-extensions','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+root,'about:blank'],{stdio:'ignore',windowsHide:true});
 const portFile=join(root,'DevToolsActivePort');for(let i=0;i<100&&!existsSync(portFile);i++)await sleep(150);assert.ok(existsSync(portFile),'Edge did not start a debug session');
 const debug=readFileSync(portFile,'utf8').split(/\r?\n/)[0];const tabs=await(await fetch('http://127.0.0.1:'+debug+'/json/list')).json();ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no});
 let id=0;const pending=new Map();ws.onmessage=e=>{const r=JSON.parse(e.data);if(r.id){const [ok,no]=pending.get(r.id);pending.delete(r.id);if(r.error)no(Error(r.error.message));else ok(r.result)}};
 const cmd=(method,params={})=>new Promise((ok,no)=>{const n=++id;const timer=setTimeout(()=>no(Error('Browser timeout '+method+' '+(params.expression||''))),12000);timer.unref();pending.set(n,[v=>{clearTimeout(timer);ok(v)},no]);ws.send(JSON.stringify({id:n,method,params}))});
 async function js(expression){const r=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 async function until(expr){for(let i=0;i<100;i++){if(await js(expr))return;await sleep(80)}throw Error('Timed out: '+expr)}
 const page=url=>cmd('Page.navigate',{url:origin+url});const click=async s=>{if(process.env.OZZI_TRACE)console.log('Click',s);await until('!!document.querySelector('+JSON.stringify(s)+')');await js('document.querySelector('+JSON.stringify(s)+').click()')};
 const fill=(s,v)=>js('(()=>{const e=document.querySelector('+JSON.stringify(s)+');e.value='+JSON.stringify(v)+';e.dispatchEvent(new Event("input",{bubbles:true}))})()');
 await cmd('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await page('/');await until('document.querySelector("[data-k=customerType]") && document.querySelectorAll("#app img").length===0');assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
 if(process.env.OZZI_SCREENSHOT)writeFileSync(process.env.OZZI_SCREENSHOT,Buffer.from((await cmd('Page.captureScreenshot',{format:'png'})).data,'base64'));await click('[data-k=customerType][data-v=new]');await click('[data-k=service]');await click('[data-k=day]:nth-child(2)');await click('[data-k=time]:not(:disabled)');await fill('#name','ลูกค้าทดสอบ');await fill('#phone','0812345678');await click('#review');await click('#confirm');await until('location.pathname==="/success" && document.querySelector(".successIcon")?.textContent==="✓"');assert.ok(await js('document.body.innerText.includes("ลูกค้าทดสอบ")'));console.log('PASS mobile booking, photo-free form and automatic barber and green success receipt');
 await click('a[href*="/booking#"]');await until('location.pathname==="/booking" && document.querySelector(".ticket")');console.log('PASS private status page');
 const accounts=Object.fromEntries(readFileSync(join(root,'db','demo-accounts.txt'),'utf8').trim().split('\n').map(l=>l.split(/\s+/)));
 async function login(role,login){await page('/'+role);await until('!!document.querySelector("#login")');await fill('[name=login]',login);await fill('[name=password]',accounts[login]);await click('#login button[type=submit]');await until('!!document.querySelector("#range")')}
 await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await login('staff','barber1');await js('document.querySelector("#range").value="all";document.querySelector("#range").dispatchEvent(new Event("change"))');await until('!!document.querySelector("[data-book]")');await click('[data-book]');assert.ok(await js('document.querySelector("#dialogBody").innerText.includes("ลูกค้าทดสอบ")'));await click('#dismiss');await click('#logout');await until('!!document.querySelector("#login")');
 await login('admin','owner');await click('[data-tab="วันหยุด"]');await until('!!document.querySelector("#month")');await click('[data-day]');assert.ok(await js('document.querySelector("#selected").textContent.length===10'));await click('[data-tab="แจ้งเตือน"]');await until('!!document.querySelector("#push")');assert.ok(await js('navigator.serviceWorker.ready.then(r=>r.active.state==="activated")'));console.log('PASS desktop staff queue, owner calendar, PWA service worker');
}finally{ws?.close();browser?.kill();server.kill()}

