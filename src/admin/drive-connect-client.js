// Browser helper: no token storage, no provider error echo, no arbitrary redirect.
import {validPickerConfig} from './drive-picker.js'
const origin='https://www.arnite.me'
const callback=origin+'/api/drive-oauth/callback'
const drive='https://www.googleapis.com/auth/drive.file'
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const opaque=/^[A-Za-z0-9_-]{43}$/u
const unavailable=code=>Object.assign(new Error('Drive request unavailable'),{code})
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))
export function freshDriveClaims(claims,owner,session,now=Math.floor(Date.now()/1000)){
 return !!claims&&claims.sub===owner&&claims.role==='authenticated'&&claims.aud==='authenticated'&&claims.aal==='aal2'&&
 claims.is_anonymous===false&&claims.client_id==null&&uuid.test(claims.session_id??'')&&
 (!session||claims.session_id===session)&&Number.isSafeInteger(claims.exp)&&claims.exp>now&&Array.isArray(claims.amr)&&
 claims.amr.some(e=>e?.method==='totp'&&Number.isSafeInteger(e.timestamp)&&e.timestamp>=now-285&&e.timestamp<=now+10)
}
// The server pins the exact private storage email and verifies Google identity. Do not embed it in public JS.
export function verifiedGoogleLocation(value){
 try{
  if(typeof value!=='string'||value.length>4096||Array.from(value).some(char=>char.charCodeAt(0)<=32||char.charCodeAt(0)===127))return null
  const u=new URL(value),p=u.searchParams
  const keys=['client_id','redirect_uri','response_type','scope','state','nonce','code_challenge','code_challenge_method','access_type','prompt','include_granted_scopes','login_hint']
  if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.username||u.password||u.hash||
     [...p.keys()].length!==keys.length||keys.some(k=>p.getAll(k).length!==1)||
     !/^[-A-Za-z0-9]{1,180}\.apps\.googleusercontent\.com$/.test(p.get('client_id')||'')||
     p.get('redirect_uri')!==callback||p.get('response_type')!=='code'||p.get('scope')!=='openid email '+drive||
     !opaque.test(p.get('state')||'')||!opaque.test(p.get('nonce')||'')||!opaque.test(p.get('code_challenge')||'')||
     p.get('code_challenge_method')!=='S256'||p.get('access_type')!=='offline'||p.get('prompt')!=='consent'||
     p.get('include_granted_scopes')!=='false'||!/^[a-z0-9.]{3,64}@gmail\.com$/.test(p.get('login_hint')||''))return null
  return u.href
 }catch{return null}
}
export function driveCallbackHint(hash){
 return hash==='#drive-connected'||hash==='#drive-unavailable'
}
export async function requestDrive(auth,owner,verb,{sessionId,transport=globalThis.fetch,signal,now=()=>Math.floor(Date.now()/1000)}={}){
 if(!uuid.test(owner??'')||!['status','start','picker'].includes(verb)||typeof transport!=='function')throw unavailable('session')
 const initial=await auth.getSession(),session=initial.data?.session,token=session?.access_token
 if(initial.error||session?.user?.id!==owner||typeof token!=='string'||!/^[A-Za-z0-9_.-]{1,18000}$/u.test(token))throw unavailable('session')
 const signed=await auth.getClaims(token),claims=signed.data?.claims
 if(signed.error||claims?.sub!==owner||!uuid.test(claims.session_id??''))throw unavailable('session')
 if(!freshDriveClaims(claims,owner,sessionId,now()))throw unavailable('verify')
 const actual=await auth.getUser(token),current=await auth.getSession()
 if(actual.error||actual.data?.user?.id!==owner||current.error||current.data?.session?.user?.id!==owner||current.data.session.access_token!==token||signal?.aborted)throw unavailable('session')
 const response=await transport('/api/drive-oauth/'+verb,{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}',signal})
 if(!response.ok||response.status!==200)throw unavailable('unavailable')
 const raw=await response.text()
 if(typeof raw!=='string'||raw.length>8192)throw unavailable('unavailable')
 let result;try{result=JSON.parse(raw)}catch{throw unavailable('unavailable')}
 const post=await auth.getSession()
 if(post.error||post.data?.session?.user?.id!==owner||post.data.session.access_token!==token||signal?.aborted)throw unavailable('session')
 if(verb==='status'){
  if(!exact(result,['status'])||!['not-connected','pending','authorization-saved'].includes(result.status))throw unavailable('unavailable')
  return {status:result.status,sessionId:claims.session_id}
 }
 if(verb==='picker'){
  if(!exact(result,['picker'])||!validPickerConfig(result.picker))throw unavailable('unavailable')
  return {picker:result.picker,sessionId:claims.session_id}
 }
 const location=exact(result,['authorize'])&&verifiedGoogleLocation(result.authorize)
 if(!location)throw unavailable('unavailable')
 return {location}
}
