import test from 'node:test';
import assert from 'node:assert/strict';
import {handle, DoorGuard} from './worker.mjs';
const TOKEN = 'a'.repeat(64);
const SECRET = 'b'.repeat(64);
const DEVICE = 'd04d49aa-c303-4b52-82fa-8bc8cc3c231f';
const IP = '203.0.113.9';
const env = {MODE:'probe', GATEWAY_TOKEN:TOKEN, R12_DEVICE_ID:DEVICE, R12_DEVICE_SECRET:SECRET, SITE_IPS:IP, DOOR_GUARD:{idFromName(){return 'test'},get(){return {fetch:async()=>new Response(null,{status:204})}}}};
const req = (pin='000000', token=TOKEN, ip=IP, suffix='') => new Request(`https://example.workers.dev/verify?accessKey=${pin}&deviceId=ROTHERHAM-A02S-01&gatewayToken=${token}${suffix}`,{headers:{'CF-Connecting-IP':ip}});
const allow = () => new Response(JSON.stringify({allowed:true,decision:'allow',unlockPermitted:true}),{status:200});
const never = async () => {throw Error('unexpected upstream')};
const valid = async r => (await r.json()).isvalid;
test('probe cannot unlock even if upstream allows',async()=>{
 let calls=0;
 const r=await handle(req(),env,async (url,opts)=>{
  calls++;
  assert.equal(url,'https://app.r12.live/api/club/access/decision');
  assert.equal(opts.method,'POST');
  assert.equal(opts.headers.authorization,'Bearer '+SECRET);
  assert.equal(opts.headers['x-r12-device-id'],DEVICE);
  assert.deepEqual(JSON.parse(opts.body),{credential:'000000',credentialType:'pin'});
  return allow();
 });
 assert.equal(calls,1); assert.equal(await valid(r),false);
 assert.match(r.headers.get('cache-control'),/no-store/);
});
test('probe mode does not forward real-looking PINs',async()=>{let called=false; assert.equal(await valid(await handle(req('123456'),env,async()=>{called=true;return allow()})),false);assert.equal(called,false)});
test('live approves only explicit allow and unlock',async()=>assert.equal(await valid(await handle(req('123456'),{...env,MODE:'live'},async()=>allow())),true));
test('live denies missing unlockPermitted and other partial responses',async()=>{
 for(const data of [{allowed:true,decision:'allow'},{allowed:true,decision:'deny',unlockPermitted:true},{allowed:false,decision:'allow',unlockPermitted:true},null]){
 assert.equal(await valid(await handle(req('123456'),{...env,MODE:'live'},async()=>new Response(JSON.stringify(data)))),false);
 }
});
test('denies wrong IP, token, duplicates, invalid PIN, absent secrets, incorrect mode and invalid source without contacting upstream',async()=>{
 for(const [r,e] of [[req('000000',TOKEN,'203.0.113.10'),env],[req('000000','c'.repeat(64)),env],[req('000000',TOKEN,IP,'&accessKey=000000'),env],[req('bad'),env],[req(),{...env,R12_DEVICE_SECRET:''}],[req(),{...env,MODE:''}],[new Request('https://example.workers.dev/verify?accessKey=000000&deviceId=ROTHERHAM-A02S-01&gatewayToken='+TOKEN),env]]){
 let called=false;assert.equal(await valid(await handle(r,e,async()=>{called=true;return allow()})),false);assert.equal(called,false)
 }
});
test('denies guard refusal, HTTP error, invalid JSON and transport error',async()=>{
 const blocked={...env,MODE:'live',DOOR_GUARD:{idFromName(){return 'test'},get(){return {fetch:async()=>new Response(null,{status:429})}}}};
 assert.equal(await valid(await handle(req(),blocked,never)),false);
 for(const f of [async()=>new Response('',{status:500}),async()=>new Response('not json'),never]) assert.equal(await valid(await handle(req(),{...env,MODE:'live'},f)),false);
});
test('guard suppresses replay and caps attempts',async()=>{
 const data=new Map();
 const guard=new DoorGuard({storage:{transaction:f=>f({get:k=>data.get(k),put:(k,v)=>data.set(k,v)})}});
 const claim=fp=>guard.fetch(new Request('https://guard.invalid/claim',{method:'POST',body:JSON.stringify({fingerprint:fp})}));
 assert.equal((await claim('a'.repeat(64))).status,204);
 assert.equal((await claim('a'.repeat(64))).status,429);
 for(let i=0;i<59;i++) assert.equal((await claim(i.toString(16).padStart(64,'0'))).status,204);
 assert.equal((await claim('c'.repeat(64))).status,429);
});
