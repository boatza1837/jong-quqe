import {createECDH,createHmac,randomBytes,generateKeyPairSync,createPrivateKey,sign,createCipheriv} from 'node:crypto';
const buf=s=>Buffer.from(s,'base64url');
const enc=b=>Buffer.from(b).toString('base64url');
const cat=(...p)=>Buffer.concat(p);
const mac=(key,data)=>createHmac('sha256',key).update(data).digest();
const expand=(key,label,n)=>mac(key,cat(label,Buffer.from([1]))).subarray(0,n);
export function createKeys(){
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'jwk'});
 return {private:key,public:enc(cat(Buffer.from([4]),buf(key.x),buf(key.y)))};
}
export function validateSubscription(s){
 const u=new URL(s.endpoint);
 const hosts=['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com','push.apple.com','notify.windows.com','push.microsoft.com'];
 if(u.protocol!=='https:'||u.username||u.password||u.port||!hosts.some(h=>u.hostname===h||u.hostname.endsWith('.'+h))||buf(s.keys.auth).length!==16||buf(s.keys.p256dh).length!==65)throw Error('ข้อมูลอุปกรณ์ไม่ถูกต้อง');
 const key=createECDH('prime256v1');key.generateKeys();key.computeSecret(buf(s.keys.p256dh));
}
export async function deliver(s,payload,keys,subject){
 const client=buf(s.keys.p256dh), sender=createECDH('prime256v1');sender.generateKeys();
 const shared=sender.computeSecret(client), pub=sender.getPublicKey();
 const ikm=expand(mac(buf(s.keys.auth),shared),cat(Buffer.from('WebPush: info\0'),client,pub),32);
 const salt=randomBytes(16), prk=mac(salt,ikm);
 const cipher=createCipheriv('aes-128-gcm',expand(prk,Buffer.from('Content-Encoding: aes128gcm\0'),16),expand(prk,Buffer.from('Content-Encoding: nonce\0'),12));
 const body=cat(salt,Buffer.from([0,0,16,0,65]),pub,cipher.update(cat(Buffer.from(JSON.stringify(payload)),Buffer.from([2]))),cipher.final(),cipher.getAuthTag());
 const token=[{alg:'ES256',typ:'JWT'},{aud:new URL(s.endpoint).origin,exp:Math.floor(Date.now()/1000)+3600,sub:subject}].map(v=>enc(JSON.stringify(v))).join('.');
 const sig=sign('sha256',Buffer.from(token),{key:createPrivateKey({key:keys.private,format:'jwk'}),dsaEncoding:'ieee-p1363'});
 return (await fetch(s.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'vapid t='+token+'.'+enc(sig)+', k='+keys.public,TTL:'600','Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream'},body})).status;
}
