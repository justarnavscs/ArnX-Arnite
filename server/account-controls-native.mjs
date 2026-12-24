// Native canary mutation logic, invoked only by reviewed same-origin server path.
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const TOKEN=/^Bearer ([A-Za-z0-9_.-]{1,18000})$/u
const allowedHours=hours=>Number.isSafeInteger(hours)&&hours>=1&&hours<=720
function response(status,body){return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}})}
function codeOf(e){return e?.code}
function rpcFailure(error){
  if(codeOf(error)==='PT428')return response(428,{error:'Fresh authenticator verification required.'})
  if(codeOf(error)==='PT429')return response(429,{error:'Wait before another account change.'})
  if(codeOf(error)==='42501')return response(403,{error:'Account action not permitted.'})
  if(codeOf(error)==='PT409')return response(409,{error:'Action must be reconciled before retrying.'})
  return response(503,{error:'Account action unavailable.'})
}
function authProof(claims,actor,now){
  if(claims?.sub!==actor||claims.role!=='authenticated'||claims.is_anonymous===true||claims.client_id!=null||
    claims.aal!=='aal2'||!UUID.test(claims.session_id??''))return null
  const proof=Math.max(-Infinity,...(Array.isArray(claims.amr)?claims.amr:[]).filter(x=>x?.method==='totp'&&Number.isSafeInteger(x.timestamp)).map(x=>x.timestamp))
  if(proof<now-300||proof>now+10)return null
  return {session:claims.session_id,proof}
}
export function exactProviderUser(user,target) {
  return user?.id===target && /^fake[123]@arnite-canary\.invalid$/u.test(user?.email??'')
}
export function providerStatusMatches(status,user,target,expiresAt,now=Date.now()) {
  if(!exactProviderUser(user,target))return false
  const until=user.banned_until==null?null:Date.parse(user.banned_until)
  if(until!==null&&!Number.isFinite(until))return false
  if(status==='cleared')return until===null||until<=now
  if(status==='banned')return until!==null&&until>now+99*365*24*3600000
  if(status==='suspended')return until!==null&&until>now&&Number.isFinite(Date.parse(expiresAt))&&Math.abs(until-Date.parse(expiresAt))<2000
  return false
}
export function createCanaryPhase2Handler({backend,origin,now=()=>Math.floor(Date.now()/1000)}) {
  return async req=>{
    // Separate isolated test route only, exact configured origin; no browser-supplied role/actor/session/proof.
    if(req.method!=='POST')return response(405,{error:'POST required.'})
    if(!backend||!origin)return response(503,{error:'Not configured.'})
    if(req.headers.get('origin')!==origin||req.headers.get('sec-fetch-site')!=='same-origin'||
       !/^application\/json(?:\s*;|$)/i.test(req.headers.get('content-type')??''))return response(403,{error:'Invalid request origin.'})
    const token=TOKEN.exec(req.headers.get('authorization')??'')?.[1]
    if(!token)return response(401,{error:'Sign in again.'})
    let input
    try{const text=await req.text();if(text.length>2048)return response(400,{error:'Invalid request.'});input=JSON.parse(text)}catch{return response(400,{error:'Invalid request.'})}
    if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).sort().join(',')!=='action,hours,requestId,target'||
       !UUID.test(input.target??'')||!UUID.test(input.requestId??'')||
       !['banned','suspended','cleared'].includes(input.action)||
       (input.action==='suspended'?!allowedHours(input.hours):input.hours!==null))return response(400,{error:'Invalid account action.'})
    let actor,proof,prepared=false
    try{
      const auth=await backend.auth.getUser(token)
      actor=auth.data?.user?.id
      if(auth.error||!UUID.test(actor??''))return response(401,{error:'Sign in again.'})
      const signed=await backend.auth.getClaims(token)
      proof=signed.error?null:authProof(signed.data?.claims,actor,now())
      if(!proof)return response(428,{error:'Fresh authenticator verification required.'})
      const args={actor,session_ref:proof.session,proof:proof.proof,target:input.target,request_id:input.requestId}
      const begin=await backend.rpc('arnite_canary_phase2_begin',{...args,action:input.action,hours:input.hours})
      if(begin.error)return rpcFailure(begin.error)
      if(!['pending_restrict','pending_clear'].includes(begin.data))return response(503,{error:'Unconfirmed action.'})
      prepared=true
      // Native Admin API only, never reconstruct auth internals or accept a client-chosen duration.
      // Long provider ban plus indefinite database marker; do not claim native provider duration itself is forever.
      const duration=input.action==='cleared'?'none':input.action==='banned'?'876000h':input.hours+'h'
      const changed=await backend.auth.admin.updateUserById(input.target,{ban_duration:duration})
      const user=changed.data?.user
      if(changed.error||user?.id!==input.target)return response(503,{error:'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.',confirmed:false})
      const until=user.banned_until??null
      if(until!==null&&(typeof until!=='string'||!Number.isFinite(Date.parse(until))))return response(503,{error:'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.',confirmed:false})
      if(input.action!=='cleared'){
        const expected=(input.action==='banned'?876000:input.hours)*3600000
        const observed=typeof until==='string'?Date.parse(until)-now()*1000:NaN
        // Never report a confirmed duration if the native provider returned a materially different expiry.
        if(!Number.isFinite(observed)||Math.abs(observed-expected)>120000)return response(503,{error:'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.',confirmed:false})
      }
      const finish=await backend.rpc('arnite_canary_phase2_finish',{...args,provider_banned_until:until})
      if(finish.error||finish.data!==input.action)return response(503,{error:'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.',confirmed:false})
      // The approved atomic finish confirms the existing-session revocation transaction, not every concurrent session.
      // A fresh provider lookup must still match the exact reserved synthetic account and returned expiry.
      const fresh=await backend.auth.admin.getUserById(input.target)
      const observed=fresh.data?.user
      if(fresh.error||!providerStatusMatches(input.action,observed,input.target,until,now()*1000)||
        (input.action!=='cleared'&&Math.abs(Date.parse(observed.banned_until)-Date.parse(until))>=2000))
        return response(503,{error:'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.',confirmed:false})
      return response(200,{status:finish.data,confirmed:true,scope:'native-provider-and-revocation-transaction'})
    }catch{return response(503,{error:prepared?'Provider action not confirmed. Account may still be able to sign in or use Active Devices. Operator reconciliation required.':'Account action unavailable.',confirmed:false})}
  }
}
