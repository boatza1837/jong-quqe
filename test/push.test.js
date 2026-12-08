import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes,hkdfSync,createDecipheriv,createPublicKey,verify} from 'node:crypto';
import {createKeys,deliver,validateSubscription} from '../push.js';
test('web push envelope encrypts for selected device and signs the VAPID request',async t=>{
 const client=createECDH('prime256v1');client.generateKeys();const auth=randomBytes(16),endpoint='https://web.push.apple.com/test',keys=createKeys();
 const sub={endpoint,keys:{auth:auth.toString('base64url'),p256dh:client.getPublicKey().toString('base64url')}};
 validateSubscription(sub);assert.throws(()=>validateSubscription({...sub,endpoint:'http://localhost/private'}));
 const payload={title:'OZZI',body:'จองคิวใหม่',booking:12,url:'/staff#q12'};
 t.mock.method(globalThis,'fetch',async(url,req)=>{
 assert.equal(url,endpoint);const body=req.body,salt=body.subarray(0,16),pub=body.subarray(21,21+body[20]),record=body.subarray(21+body[20]);
 const hk=(ikm,salt,info,n)=>Buffer.from(hkdfSync('sha256',ikm,salt,info,n));
 const ikm=hk(client.computeSecret(pub),auth,Buffer.concat([Buffer.from('WebPush: info\0'),client.getPublicKey(),pub]),32);
 const dec=createDecipheriv('aes-128-gcm',hk(ikm,salt,'Content-Encoding: aes128gcm\0',16),hk(ikm,salt,'Content-Encoding: nonce\0',12));dec.setAuthTag(record.subarray(-16));const plain=Buffer.concat([dec.update(record.subarray(0,-16)),dec.final()]);assert.equal(plain.at(-1),2);assert.deepEqual(JSON.parse(plain.subarray(0,-1)),payload);
 const jwt=req.headers.Authorization.match(/t=([^,]+)/)[1].split('.');const claims=JSON.parse(Buffer.from(jwt[1],'base64url'));assert.equal(claims.aud,new URL(endpoint).origin);
 const key=createPublicKey({key:{kty:'EC',crv:'P-256',x:keys.private.x,y:keys.private.y},format:'jwk'});assert.ok(verify('sha256',Buffer.from(jwt.slice(0,2).join('.')),{key,dsaEncoding:'ieee-p1363'},Buffer.from(jwt[2],'base64url')));return {status:201}});
 assert.equal(await deliver(sub,payload,keys,'mailto:owner@example.com'),201)
});

