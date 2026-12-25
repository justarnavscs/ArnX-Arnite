import { useEffect, useRef, useState } from 'react'
import { authResult, supabase } from '../lib/supabase'
import { RecheckCode } from './AdminAccountControls'
import { Alert, Button } from './ui'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
function fresh(claims, actorId, sessionId) {
  const now = Math.floor(Date.now() / 1000)
  return claims?.sub===actorId && claims.role==='authenticated' && claims.aal==='aal2' &&
    claims.is_anonymous===false && claims.client_id==null && uuid.test(claims.session_id??'') &&
    claims.session_id===sessionId && Array.isArray(claims.amr) &&
    claims.amr.some(e => e?.method==='totp' && Number.isSafeInteger(e.timestamp) && e.timestamp>=now-300 && e.timestamp<=now+10)
}
export default function RoleChangeVerification({ actorId, target, description, next, onCancel, onChanged }) {
  const [proof,setProof]=useState(null), [error,setError]=useState(''), [busy,setBusy]=useState(false)
  const active=useRef(false), pending=useRef(false), controller=useRef(null)
  useEffect(()=>{active.current=true;return()=>{active.current=false;controller.current?.abort()}},[])
  async function confirm() {
    if (!proof || pending.current) return
    pending.current=true;setBusy(true);setError('')
    try {
      const auth=supabase.auth
      const session=authResult(await auth.getSession())?.session
      const token=session?.access_token
      if(!token || session?.user?.id!==actorId) throw Error('Session changed')
      const claims=authResult(await auth.getClaims(token))?.claims
      if(!fresh(claims,actorId,proof)) throw Error('Session changed or expired')
      const actual=authResult(await auth.getUser(token))?.user
      const current=authResult(await auth.getSession())?.session
      if(!active.current || actual?.id!==actorId || current?.access_token!==token) throw Error('Session changed')
      const url=new URL('/rest/v1/rpc/arnite_set_role',import.meta.env.VITE_SUPABASE_URL)
      controller.current=new AbortController()
      const response=await fetch(url,{method:'POST',headers:{apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({target,new_role:next}),cache:'no-store',redirect:'error',credentials:'omit',signal:controller.current.signal})
      if(!response.ok) throw Error('Server rejected')
      if(active.current)onChanged()
    }catch{if(active.current){setProof(null);setError('Role change not confirmed. Verify a fresh authenticator and review again.')}}
    finally {pending.current=false;if(active.current)setBusy(false)}
  }
  return <section aria-label="Verify role change" className="rounded-2xl border border-black/15 bg-white p-4 space-y-3">
    <p className="font-semibold">Review role change: {description}</p>
    <Alert>{error}</Alert>
    {!proof && <RecheckCode key={actorId+target} userId={actorId} onCancel={onCancel} onVerified={claims=>{
      if(fresh(claims,actorId,claims?.session_id)){setProof(claims.session_id);setError('')}
      else setError('Could not confirm a fresh signed authenticator session.')
    }}/>}
    {proof && <><p role="status">Authenticator verified. Confirm the exact role change.</p><Button busy={busy} onClick={()=>void confirm()}>Confirm role change</Button><Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel role change</Button></>}
  </section>
}
