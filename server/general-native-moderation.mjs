// Independent ordinary-member provider-native moderation. No general RLS/session-helper modification.
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const TOKEN=/^Bearer ([A-Za-z0-9_.-]{1,18000})$/u
const scope='native-provider-and-existing-session-revocation'
const uncertain='Not confirmed. Provider sign-in or preissued JWT/device access may still be possible. Operator reconciliation required.'
const send=(status,body)=>({status,body})
const reject=error=>send(error?.code==='PT428'?428:error?.code==='PT429'?429:error?.code==='PT409'?409:error?.code==='42501'?403:503,{error:error?.code==='PT428'?'Fresh authenticator verification required.':error?.code==='PT429'?'Wait before another account change.':uncertain,confirmed:false})
function proofOf(claims,actor,now){
 if(claims?.sub!==actor||claims.role!=='authenticated'||claims.is_anonymous===true||claims.client_id!=null||claims.aal!=='aal2'||!UUID.test(claims.session_id??''))return null
 const proof=Math.max(-Infinity,...(Array.isArray(claims.amr)?claims.amr:[]).filter(x=>x?.method==='totp'&&Number.isSafeInteger(x.timestamp)).map(x=>x.timestamp))
 return proof>=now-300&&proof<=now+10?proof:null
}
export function generalNativeHandler({backend,staffDelegated=false,now=()=>Math.floor(Date.now()/1000)}){
 return async(token,input)=>{
  const namespace=staffDelegated?'arnite_staff_moderation_':'arnite_general_moderation_'
 let prepared=false
  try{
   const auth=await backend.auth.getUser(token),actor=auth.data?.user?.id
   if(auth.error||!UUID.test(actor??''))return send(401,{error:'Sign in again.'})
   const signed=await backend.auth.getClaims(token),claims=signed.data?.claims
   if(signed.error||claims?.sub!==actor||claims?.role!=='authenticated'||claims?.is_anonymous===true||claims?.client_id!=null||!UUID.test(claims?.session_id??''))return send(403,{error:'Not permitted.'})
   if(input&&Object.keys(input).join(',')==='directory_page'){
     if(!staffDelegated)return send(403,{error:'Not permitted.'})
     if(!Number.isSafeInteger(input.directory_page)||input.directory_page<0||input.directory_page>9999)return send(400,{error:'Invalid directory request.'})
     const r=await backend.rpc('arnite_staff_moderation_directory',{actor,session_ref:claims.session_id,page_index:input.directory_page})
     if(r.error)return reject(r.error)
     const v=r.data
     if(v?.enabled!==true||v.scope!==scope||!Array.isArray(v.rows)||v.rows.length>26||!v.rows.every(x=>UUID.test(x?.id??'')&&['viewer','commenter'].includes(x.role)))return send(503,{error:'Directory unavailable.'})
     return send(200,v)
   }
   const status=targets=>backend.rpc(namespace+'status',{actor,session_ref:claims.session_id,targets})
   if(input&&Object.keys(input).join(',')==='targets'&&Array.isArray(input.targets)){
     if(input.targets.length>50||input.targets.some(id=>typeof id!=='string'||!UUID.test(id)))return send(400,{error:'Invalid request.'})
     const r=await status([...new Set(input.targets)]);if(r.error)return reject(r.error)
     const v=r.data
     if(v?.enabled!==true||v.scope!==scope||!Array.isArray(v.allowed_ids)||!v.allowed_ids.every(id=>UUID.test(id)&&input.targets.includes(id))||!Array.isArray(v.restrictions))return send(503,{error:'Account status unavailable.'})
     return send(200,v)
   }
   if(!input||Object.keys(input).sort().join(',')!=='action,hours,requestId,target'||!UUID.test(input.target??'')||!UUID.test(input.requestId??'')||!['banned','suspended','cleared'].includes(input.action)||(input.action==='suspended'?(!Number.isSafeInteger(input.hours)||input.hours<1||input.hours>720):input.hours!==null))return send(400,{error:'Invalid account action.'})
   const proof=proofOf(claims,actor,now())
   if(proof===null)return send(428,{error:'Fresh authenticator verification required.'})
   const pre=await status([input.target])
   if(pre.error||pre.data?.enabled!==true||!pre.data?.allowed_ids?.includes(input.target))return send(403,{error:'Account action not permitted.'})
   if(pre.data.restrictions?.some(x=>x.id===input.target&&x.status==='unconfirmed'))return send(409,{error:uncertain,confirmed:false})
   const args={actor,session_ref:claims.session_id,proof,target:input.target,request_id:input.requestId}
   const begin=await backend.rpc(namespace+'begin',{...args,action:input.action,hours:input.hours})
   if(begin.error)return reject(begin.error)
   if(!['pending_restrict','pending_clear'].includes(begin.data))return send(503,{error:uncertain,confirmed:false})
   prepared=true
   // Exact per-target promotion interlock is required by activation. Recheck before native call.
   if(!staffDelegated){
     const recheck=await status([input.target])
     if(recheck.error||!recheck.data?.allowed_ids?.includes(input.target))return send(503,{error:uncertain,confirmed:false})
   }
   // Staff begin is a committed authorization boundary; a later revocation cannot undo a dispatched native call. Never retry an uncertain action.
   const duration=input.action==='cleared'?'none':input.action==='banned'?'876000h':input.hours+'h'
   const changed=await backend.auth.admin.updateUserById(input.target,{ban_duration:duration})
   if(changed.error||changed.data?.user?.id!==input.target)return send(503,{error:uncertain,confirmed:false})
   const until=changed.data.user.banned_until??null
   if(input.action==='cleared'){
     if(until!==null&&(!Number.isFinite(Date.parse(until))||Date.parse(until)>now()*1000))return send(503,{error:uncertain,confirmed:false})
   }else{
     const desired=(input.action==='banned'?876000:input.hours)*3600000
     if(typeof until!=='string'||!Number.isFinite(Date.parse(until))||Math.abs(Date.parse(until)-now()*1000-desired)>120000)return send(503,{error:uncertain,confirmed:false})
   }
   const finish=await backend.rpc(namespace+'finish',{...args,provider_banned_until:until})
   if(finish.error||finish.data!==input.action)return send(503,{error:uncertain,confirmed:false})
   const readback=await backend.auth.admin.getUserById(input.target),observed=readback.data?.user
   const native=observed?.banned_until==null?null:Date.parse(observed.banned_until)
   if(readback.error||observed?.id!==input.target||(native!==null&&!Number.isFinite(native))||
       (input.action==='cleared'?native!==null&&native>now()*1000:native===null||native<=now()*1000||Math.abs(native-Date.parse(until))>=2000))return send(503,{error:uncertain,confirmed:false})
   return send(200,{status:finish.data,confirmed:true,scope})
  }catch{return send(503,{error:prepared?uncertain:'Account controls unavailable.',confirmed:false})}
 }
}
export function readGeneralToken(headers){return TOKEN.exec(headers.authorization||'')?.[1]||null}
