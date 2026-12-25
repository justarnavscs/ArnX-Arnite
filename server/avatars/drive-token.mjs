// Dedicated avatar server-only refresh access. No browser token output or persisted access token.
import {createDecipheriv} from 'node:crypto'
import {DRIVE} from '../../proposals/drive-oauth-protocol.mjs'
const endpoint='https://oauth2.googleapis.com/token'
const deny=()=>{throw Error('Private photo storage unavailable')}
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const validScope=s=>{
 if(typeof s!=='string'||s.length>1024)return false
 const email='https://www.googleapis.com/auth/userinfo.email',values=new Set(s.split(/ +/))
 return values.has(DRIVE)&&[...values].every(x=>[DRIVE,email,'openid','email'].includes(x))
}
function sealedToken(row,key,version,expectedOwner,expectedSubject){
 if(row?.owner!==expectedOwner||row.subject!==expectedSubject||row.keyVersion!==version||
    typeof row.ciphertext!=='string'||row.ciphertext.length>30040||!/^[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/.test(row.ciphertext))deny()
 const [iv,tag,body]=row.ciphertext.split('.').map(x=>Buffer.from(x,'base64url'))
 const d=createDecipheriv('aes-256-gcm',key,iv)
 d.setAAD(Buffer.from(JSON.stringify(['drive-vault-v1',expectedOwner,expectedSubject,version])));d.setAuthTag(tag)
 const value=JSON.parse(Buffer.concat([d.update(body),d.final()]).toString('utf8'))
 if(typeof value.refreshToken!=='string'||!/^[-A-Za-z0-9._~+/=]{8,4096}$/u.test(value.refreshToken))deny()
 return value.refreshToken
}
export function makeDriveAvatarToken({readVault,key,keyVersion,expectedOwner,expectedSubject,clientId,clientSecret,transport=globalThis.fetch,clock=Date.now}){
 if(typeof readVault!=='function'||!Buffer.isBuffer(key)||key.length!==32||!Number.isSafeInteger(keyVersion)||keyVersion<1||
    !UUID.test(expectedOwner??'')||typeof expectedSubject!=='string'||!/^[0-9]{1,128}$/.test(expectedSubject)||
    typeof clientId!=='string'||!/^[-A-Za-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)||
    typeof clientSecret!=='string'||!/^[!-~]{16,512}$/.test(clientSecret))deny()
 let cached=null,inflight=null
 async function refresh(){
  const row=await readVault()
  const refreshToken=sealedToken(row,key,keyVersion,expectedOwner,expectedSubject)
  const res=await transport(endpoint,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000),
   headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
   body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'})})
  if(!res.ok||res.url!==endpoint||res.redirected||!res.body){await res.body?.cancel().catch(()=>{});deny()}
  const reader=res.body.getReader(),parts=[];let count=0
  try{
   for(;;){const n=await reader.read();if(n.done)break;count+=n.value.byteLength;if(count>16384)deny();parts.push(Buffer.from(n.value))}
   const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)))
   if(value.error||value.token_type!=='Bearer'||typeof value.access_token!=='string'||!/^[-A-Za-z0-9._~+/=]{20,4096}$/u.test(value.access_token)||
      !Number.isSafeInteger(value.expires_in)||value.expires_in<60||value.expires_in>3600||
      (value.scope!==undefined&&!validScope(value.scope))||value.refresh_token!==undefined)deny()
   return {token:value.access_token,until:clock()+Math.min(value.expires_in-30,300)*1000}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 }
 return async()=>{
  // Always confirm current encrypted custody on each storage operation: no token use after local revoke.
  // Cached access tokens are intentionally limited to concurrent calls in this operation, not persistent.
  if(inflight)return (await inflight).token
  inflight=refresh()
  try{cached=await inflight;return cached.token}catch{deny()}finally{cached=null;inflight=null}
 }
}
