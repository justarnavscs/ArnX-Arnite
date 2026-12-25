// Unwired review candidate: strict, Google-only RS256 verifier using Node's standard crypto.
// Provider: https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken
import {createPublicKey,verify,constants} from 'node:crypto'
const KEYS_URL='https://www.googleapis.com/oauth2/v3/certs'
const EXPECTED_EMAIL='arnitestorage@gmail.com'
const deny=()=>{throw Error('Drive authorization denied')}
function decode(s,max=16384){
 if(typeof s!=='string'||s.length>max||!/^[A-Za-z0-9_-]+$/.test(s))deny()
 const b=Buffer.from(s,'base64url')
 if(b.toString('base64url')!==s)deny()
 return b
}
function object(bytes){
 const x=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
 if(!x||typeof x!=='object'||Array.isArray(x))deny()
 return x
}
async function boundedJson(response){
 if(!response.ok||response.redirected||response.url!==KEYS_URL||!response.body)deny()
 const rd=response.body.getReader(), chunks=[];let size=0
 try{
  for(;;){
   const {done,value}=await rd.read()
   if(done)break
   size+=value.byteLength
   if(size>65536)deny()
   chunks.push(Buffer.from(value))
  }
  return object(Buffer.concat(chunks))
 }finally{await rd.cancel().catch(()=>{})}
}
function keyMap(doc){
 if(!Array.isArray(doc.keys)||doc.keys.length<1||doc.keys.length>24)deny()
 const result=new Map()
 for(const k of doc.keys){
  if(!k||k.kty!=='RSA'||k.alg!=='RS256'||k.use!=='sig'||typeof k.kid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(k.kid)||result.has(k.kid))deny()
  const n=decode(k.n,2048), e=decode(k.e,12)
  if(n.length<256||n.length>512||e.length>4||!e.length||['d','p','q','dp','dq','qi','oth'].some(x=>Object.hasOwn(k,x)))deny()
  const key=createPublicKey({format:'jwk',key:{kty:'RSA',n:k.n,e:k.e}})
  if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength<2048||key.asymmetricKeyDetails?.modulusLength>4096)deny()
  result.set(k.kid,key)
 }
 return result
}
// No request-derived URL or key material; fetch injection exists solely for isolated tests.
export function createGoogleRs256Verifier({clientId,clock=Date.now,fetchKeys=globalThis.fetch}){
 if(typeof clientId!=='string'||!/^[-A-Za-z0-9]{1,180}\.apps\.googleusercontent\.com$/.test(clientId)||typeof fetchKeys!=='function'||typeof clock!=='function')deny()
 let cache=new Map(),expires=0,lastAttempt=-Infinity,inFlight=null
 async function load(){
  if(inFlight)return inFlight
  if(clock()-lastAttempt<10000)deny()
  lastAttempt=clock()
  inFlight=(async()=>{
   const res=await fetchKeys(KEYS_URL,{method:'GET',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000),headers:{Accept:'application/json'}})
   const map=keyMap(await boundedJson(res))
   const cc=res.headers.get('cache-control')||'',age=Number(res.headers.get('age')||0)
   const max=cc.match(/(?:^|,)\s*max-age=(\d+)(?:\s*,|\s*$)/i)
   const seconds=!/no-store|no-cache/i.test(cc)&&max&&Number.isFinite(age)&&age>=0?Math.max(0,Math.min(600,Number(max[1])-age)):0
   cache=map;expires=clock()+seconds*1000
   return map
  })()
  try{return await inFlight}finally{inFlight=null}
 }
 return async function verifyIdToken(token,nonce){
  try{
   if(typeof token!=='string'||token.length>16384||typeof nonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(nonce))deny()
   const p=token.split('.');if(p.length!==3)deny()
   const h=object(decode(p[0],2048)),body=decode(p[1],12288),sig=decode(p[2],1024)
   if(h.alg!=='RS256'||(h.typ!==undefined&&h.typ!=='JWT')||typeof h.kid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(h.kid)||Object.keys(h).some(x=>!['alg','typ','kid'].includes(x)))deny()
   const keys=clock()<expires&&cache.has(h.kid)?cache:await load()
   const key=keys.get(h.kid)
   if(!key||!verify('RSA-SHA256',Buffer.from(p[0]+'.'+p[1]),{key,padding:constants.RSA_PKCS1_PADDING},sig))deny()
   const c=object(body),now=Math.floor(clock()/1000)
   if(!['accounts.google.com','https://accounts.google.com'].includes(c.iss)||c.aud!==clientId||(c.azp!==undefined&&c.azp!==clientId)||c.nonce!==nonce||
      !Number.isSafeInteger(c.exp)||!Number.isSafeInteger(c.iat)||c.exp<=now||c.iat>now+30||c.iat<now-300||c.exp<=c.iat||c.exp-c.iat>7200||
      (c.nbf!==undefined&&(!Number.isSafeInteger(c.nbf)||c.nbf>now))||c.email!==EXPECTED_EMAIL||c.email_verified!==true||
      typeof c.sub!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(c.sub))deny()
   return {iss:c.iss,aud:c.aud,iat:c.iat,exp:c.exp,nonce:c.nonce,email:c.email,email_verified:true,sub:c.sub}
  }catch{deny()}
 }
}
