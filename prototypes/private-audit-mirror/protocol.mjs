// Private, disabled prototype only. No hosting route, database or Google integration.
// Durable claimNonce and narrow readProjection adapters must be implemented and reviewed
// separately. This code has no access to real accounts or service-role credentials.
import { createHmac, timingSafeEqual } from 'node:crypto'
const lanes = { admin: ['ban','suspend','unblock','role_change','publish','push_send','delete'], staff: ['login','logout','factor_enroll','factor_revoke'] }
const hex = /^[a-f0-9]{64}$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const fields = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).sort().join(',') === keys.slice().sort().join(',')
const number = n => Number.isSafeInteger(n) && n >= 0
const mac = (key, domain, raw) => createHmac('sha256', key).update(domain+'\n'+raw,'utf8').digest('hex')
const matched = (actual, expected) => typeof actual === 'string' && hex.test(actual) && timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(expected,'hex'))
const requestDomain = 'arnite-audit-mirror-request-v1:POST:/api/private-audit-mirror'
const responseDomain = 'arnite-audit-mirror-response-v1'
const maxBatch = 100
function validEvent(e,lane,previous) {
  return fields(e,['seq','at','kind','phase','actor','target','hash']) &&
    number(e.seq) && e.seq === previous+1 && number(e.at) && lanes[lane].includes(e.kind) &&
    ['prepared','confirmed','failed'].includes(e.phase) &&
    (lane!=='staff'||e.phase==='confirmed') && (e.kind!=='delete'||e.phase==='confirmed') &&
    [e.actor,e.target].every(x=>x===null||(typeof x==='string'&&hex.test(x))) &&
    typeof e.hash==='string' && hex.test(e.hash)
}
export function signFixtureRequest(key, request) { const body=JSON.stringify(request); return {body,signature:mac(key,requestDomain,body)} }
export function createMirrorPull({ enabled=false, key, now=Date.now, claimNonce, readProjection }) {
  // Reject short/invalid keys; no implicit environment/default key.
  if(typeof key!=='string'||!hex.test(key)||typeof claimNonce!=='function'||typeof readProjection!=='function') throw new TypeError('Missing mirror configuration')
  return async ({body,signature})=>{
    const deny = status=>({status,body:'',signature:null})
    if(!enabled)return deny(404)
    if(typeof body!=='string'||Buffer.byteLength(body)>1024||!matched(signature,mac(key,requestDomain,body)))return deny(403)
    let q
    try {q=JSON.parse(body)}catch{return deny(403)}
    const at=now()
    if(!fields(q,['v','lane','after','limit','at','nonce'])||q.v!==1||!Object.hasOwn(lanes,q.lane)||!number(q.after)||
      !Number.isInteger(q.limit)||q.limit<1||q.limit>maxBatch||!number(q.at)||Math.abs(at-q.at)>60000||typeof q.nonce!=='string'||!uuid.test(q.nonce))return deny(403)
    // Adapter contract: atomic unique claim across ALL processes/lanes. Do not
    // substitute in-memory nonce state in production. Store expiry >= 180s.
    try {
      if(await claimNonce(q.nonce,at+180000)!==true)return deny(409)
      const events=await readProjection({lane:q.lane,after:q.after,limit:q.limit})
      if(!Array.isArray(events)||events.length>q.limit||events.some((e,i)=>!validEvent(e,q.lane,q.after+i)))return deny(503)
      const result=JSON.stringify({v:1,lane:q.lane,after:q.after,nonce:q.nonce,events})
      if(Buffer.byteLength(result)>65536)return deny(503)
      return {status:200,body:result,signature:mac(key,responseDomain,result)}
    } catch{return deny(503)}
  }
}
export function verifyFixtureResponse(key,request,result) {
  if(result.status!==200||typeof result.body!=='string'||Buffer.byteLength(result.body)>65536||!matched(result.signature,mac(key,responseDomain,result.body)))return null
  let r
  try{r=JSON.parse(result.body)}catch{return null}
  if(!fields(r,['v','lane','after','nonce','events'])||r.v!==1||r.lane!==request.lane||r.after!==request.after||r.nonce!==request.nonce||
    !Array.isArray(r.events)||r.events.length>request.limit||r.events.some((e,i)=>!validEvent(e,r.lane,r.after+i)))return null
  return r.events
}
