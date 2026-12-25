import { useEffect, useRef, useState } from 'react'
import { authResult, supabase } from '../lib/supabase'
import { AccountActionDialog, RecheckCode } from './AdminAccountControls'
import { Alert, Button } from './ui'

const rpcFor = Object.freeze({ co_owner: 'arnite_set_coowner', managing_director: 'arnite_set_managing_director' })
const labelFor = Object.freeze({ co_owner: 'Co-owner', managing_director: 'Managing Director' })
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function fresh(claims, actorId, sessionId) {
  const now = Math.floor(Date.now() / 1000)
  return claims?.sub === actorId && claims.role === 'authenticated' && claims.aal === 'aal2' &&
    claims.is_anonymous === false && claims.client_id == null && uuid.test(claims.session_id ?? '') &&
    claims.session_id === sessionId && Array.isArray(claims.amr) &&
    claims.amr.some(e => e?.method === 'totp' && Number.isSafeInteger(e.timestamp) && e.timestamp >= now - 300 && e.timestamp <= now + 10)
}

const knownStatus=new Set(['eligible','needs_authenticators','not_eligible','unavailable'])
const statusMessage={
  needs_authenticators:'This Admin needs two verified authenticators. Have them open Your account → Manage authenticator app and verify a primary and a separate backup authenticator, then refresh eligibility.',
  not_eligible:'This account is not eligible. It must still be a confirmed, unrestricted Admin.',
  unavailable:'Eligibility could not be confirmed. Refresh eligibility before continuing.',
  refresh_directory:'Cancel and refresh the user directory before attempting another change.',
}

export default function StaffRoleReview({ actorId, review, restoreFocus, onCancel, onChanged }) {
  const [proof, setProof] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [eligibility,setEligibility] = useState(review.promote?'checking':'eligible')
  const [revision,setRevision] = useState(0)
  const active = useRef(false)
  const pending = useRef(false)
  const controller = useRef(null)
  const confirmButton=useRef(null)
  useEffect(() => {
    active.current = true
    return () => { active.current = false; controller.current?.abort() }
  }, [])
  useEffect(()=>{
    if(!review.promote) return
    let current=true
    const abort=new AbortController()
    void Promise.resolve().then(async()=>{
      if(!Object.hasOwn(rpcFor,review.kind) || !uuid.test(review.target.uid) || review.target.uid===actorId) return 'not_eligible'
      const result=authResult(await supabase.rpc('arnite_staff_promotion_status',{
        target:review.target.uid,kind:review.kind,
      }).abortSignal(abort.signal))
      return knownStatus.has(result)?result:'unavailable'
    }).then(value=>{
      if(current) setEligibility(value)
    },()=>{
      if(current) setEligibility('unavailable')
    })
    return ()=>{current=false;abort.abort()}
  },[actorId,review.kind,review.promote,review.target.uid,revision])
  useEffect(()=>{
    if(proof) confirmButton.current?.focus({preventScroll:true})
  },[proof])
  const name = labelFor[review.kind]
  const title = (review.promote ? 'Assign ' : 'Revoke ') + name
  function refreshEligibility() {
    setProof(null);setError('');setEligibility('checking');setRevision(value=>value+1)
  }
  async function confirm() {
    if (!proof || eligibility!=='eligible' || pending.current || !Object.hasOwn(rpcFor, review.kind) || !uuid.test(review.target.uid) ||
      review.target.uid === actorId || review.target.role !== (review.promote ? 'admin' : review.kind)) return
    pending.current = true
    setBusy(true); setError('')
    let attempted=false
    try {
      const auth = supabase.auth
      const session = authResult(await auth.getSession())?.session
      const token = session?.access_token
      if (!token || session?.user?.id !== actorId) throw Error('Session changed')
      const claims = authResult(await auth.getClaims(token))?.claims
      if (!fresh(claims, actorId, proof)) throw Error('Session expired')
      const actual = authResult(await auth.getUser(token))?.user
      const current = authResult(await auth.getSession())?.session
      if (!active.current || actual?.id !== actorId || current?.access_token !== token) throw Error('Session changed')
      const url = new URL('/rest/v1/rpc/' + rpcFor[review.kind], import.meta.env.VITE_SUPABASE_URL)
      controller.current = new AbortController()
      // Bind the exact reviewed target and provider-verified bearer. The database
      // still validates original Owner, fresh proof, role and target eligibility.
      attempted=true
      const response = await fetch(url, {
        method: 'POST', headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: review.target.uid, expected_role: review.target.role, promote: review.promote }),
        cache: 'no-store', redirect: 'error', credentials: 'omit', signal: controller.current.signal,
      })
      if (!response.ok) {
        const code=(await response.json().catch(()=>null))?.code
        if(!active.current) return
        setProof(null)
        if(code==='PT428') setError('Owner authenticator proof expired or changed. Verify a fresh code again.')
        else if(code==='PT409') {
          setEligibility('refresh_directory')
          setError('The account role changed. Refresh the directory.')
        } else if(code==='42501' && review.promote) {
          // Eligibility can change after the first read. No raw provider text.
          refreshEligibility()
          setError('Role change not confirmed. Checking eligibility again.')
        } else {
          setEligibility('refresh_directory')
          setError('Role change not confirmed.')
        }
        return
      }
      if (active.current) onChanged()
    } catch {
      if (active.current) {
        setProof(null)
        if(attempted) {
          setEligibility('refresh_directory')
          setError('Role change not confirmed. The request outcome may be uncertain.')
        } else setError('Could not confirm the same fresh Owner session. Verify again.')
      }
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }
  return <AccountActionDialog title={title} busy={busy} restoreFocus={restoreFocus} onCancel={onCancel}>
    <p className="font-semibold [overflow-wrap:anywhere]">{review.target.displayName}</p>
    <p className="text-sm text-[#68645e] [overflow-wrap:anywhere]">{review.target.email}</p>
    <p className="text-sm">{review.promote ? 'Grant this staff role to the eligible Admin.' : 'Revoke this staff role; Admin is retained.'} The original Owner remains protected.</p>
    <Alert>{error}</Alert>
    {eligibility==='checking' && <p role="status">Checking Admin eligibility…</p>}
    {statusMessage[eligibility] && <Alert>{statusMessage[eligibility]}</Alert>}
    {eligibility!=='eligible' && <>
      {['needs_authenticators','not_eligible','unavailable'].includes(eligibility) && <Button busy={busy} variant="secondary" onClick={refreshEligibility}>Refresh eligibility</Button>}
      <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel role change</Button>
    </>}
    {eligibility==='eligible' && !proof && <><p className="text-sm font-semibold">Verify a fresh owner authenticator to continue.</p><RecheckCode userId={actorId} onCancel={onCancel} onVerified={claims => {
      if (fresh(claims, actorId, claims?.session_id)) { setProof(claims.session_id); setError('') }
      else setError('Could not confirm a fresh signed authenticator session.')
    }} /></>}
    {eligibility==='eligible' && proof && <>
      <p role="status" className="text-sm font-semibold">Authenticator verified. Review this exact change, then confirm.</p>
      <Button ref={confirmButton} busy={busy} onClick={() => void confirm()}>Confirm {title.toLowerCase()}</Button>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel role change</Button>
    </>}
  </AccountActionDialog>
}
