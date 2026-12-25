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

export default function StaffRoleReview({ actorId, review, restoreFocus, onCancel, onChanged }) {
  const [proof, setProof] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const pending = useRef(false)
  const controller = useRef(null)
  useEffect(() => {
    active.current = true
    return () => { active.current = false; controller.current?.abort() }
  }, [])
  const name = labelFor[review.kind]
  const title = (review.promote ? 'Assign ' : 'Revoke ') + name
  async function confirm() {
    if (!proof || pending.current || !Object.hasOwn(rpcFor, review.kind) || !uuid.test(review.target.uid) ||
      review.target.uid === actorId || review.target.role !== (review.promote ? 'admin' : review.kind)) return
    pending.current = true
    setBusy(true); setError('')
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
      const response = await fetch(url, {
        method: 'POST', headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: review.target.uid, expected_role: review.target.role, promote: review.promote }),
        cache: 'no-store', redirect: 'error', credentials: 'omit', signal: controller.current.signal,
      })
      if (!response.ok) throw Error('Rejected')
      if (active.current) onChanged()
    } catch {
      if (active.current) {
        setProof(null)
        setError('Role change not confirmed. Verify again, or cancel and refresh to check eligibility.')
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
    {!proof && <><p className="text-sm font-semibold">Verify a fresh owner authenticator to continue.</p><RecheckCode userId={actorId} onCancel={onCancel} onVerified={claims => {
      if (fresh(claims, actorId, claims?.session_id)) { setProof(claims.session_id); setError('') }
      else setError('Could not confirm a fresh signed authenticator session.')
    }} /></>}
    {proof && <>
      <p role="status" className="text-sm font-semibold">Authenticator verified. Review this exact change, then confirm.</p>
      <Button busy={busy} onClick={() => void confirm()}>Confirm {title.toLowerCase()}</Button>
      <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel role change</Button>
    </>}
  </AccountActionDialog>
}
