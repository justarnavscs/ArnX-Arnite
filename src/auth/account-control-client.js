import { authResult, supabase } from '../lib/supabase'
export async function accountControlRequest(actorId,body,mode='canary') {
  const claims=authResult(await supabase.auth.getClaims())?.claims
  const session=authResult(await supabase.auth.getSession())?.session
  if(claims?.sub!==actorId||session?.user?.id!==actorId||!session?.access_token)throw new Error('Session changed')
  const response=await fetch(mode==='general'?'/api/general-account-controls':'/api/account-controls',{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},body:JSON.stringify(body)})
  let result
  try{result=await response.json()}catch{throw new Error('Account control unavailable')}
  if(!response.ok)throw Object.assign(new Error(result?.error||'Account control unavailable'),{code:response.status===428?'PT428':response.status===429?'PT429':response.status===409?'PT409':response.status===503?'PT503':'DENIED'})
  return result
}
