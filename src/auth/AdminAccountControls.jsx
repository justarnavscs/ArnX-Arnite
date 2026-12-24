import { useEffect, useId, useRef, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { ownerAuthenticatorMessage, readOwnerAuthenticator } from './owner-authenticator.js'
import { Alert, Button, Field } from './ui'
import { accountControlRequest } from './account-control-client.js'


function RecheckCode({ userId, onVerified, onCancel }) {
  const [factors, setFactors] = useState(null)
  const [factor, setFactor] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef(false)
  const pending = useRef(false)
  useEffect(() => {
    active.current = true
    void readOwnerAuthenticator(supabase.auth, userId).then(({ verified }) => {
      if (active.current) { setFactors(verified); setFactor(verified[0]?.id ?? '') }
    }).catch((failure) => {
      if (active.current) setError(ownerAuthenticatorMessage(failure, 'Couldn’t find your authenticator app.'))
    })
    return () => { active.current = false }
  }, [userId])
  async function verify(event) {
    event.preventDefault()
    if (pending.current || !/^\d{6}$/.test(code) || !factors?.some(({ id }) => id === factor)) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const before = authResult(await supabase.auth.getClaims())?.claims
      if (!active.current || before?.sub !== userId || !before?.session_id) throw new Error('Session changed')
      authResult(await supabase.auth.mfa.challengeAndVerify({ factorId: factor, code }))
      const after = authResult(await supabase.auth.getClaims())?.claims
      if (after?.sub !== userId || after?.session_id !== before.session_id || after?.aal !== 'aal2') throw new Error('Session changed')
      if (active.current) onVerified()
    } catch (failure) {
      if (active.current) setError(ownerAuthenticatorMessage(failure, 'Couldn’t verify this browser. Try the newest code and confirm you are still signed in.'))
    } finally {
      pending.current = false
      if (active.current) { setCode(''); setBusy(false) }
    }
  }
  const label = useId()
  return <div className="space-y-3 rounded-xl border p-3">
    <p>Verify this browser first. Nothing changes until you confirm the account action again.</p>
    <Alert>{error}</Alert>
    {factors?.length === 0 && <p>Set up an authenticator app in <Link className="underline" href="/account">your account</Link> first.</p>}
    {!factors && !error && <p role="status">Checking your authenticator…</p>}
    {factors?.length > 0 && <form className="space-y-2" onSubmit={verify}>
      {factors.length > 1 && <label>Authenticator app
        <select value={factor} onChange={event => setFactor(event.target.value)} disabled={busy}>
          {factors.map(({ id, label }, index) => <option key={id} value={id}>{label || `Authenticator app ${index + 1}`}</option>)}
        </select></label>}
      <Field id={label} label="Six-digit authenticator code" type="password" inputMode="numeric"
        autoComplete="one-time-code" maxLength={6} value={code} disabled={busy}
        onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0,6))} />
      <Button type="submit" disabled={code.length !== 6} busy={busy}>Verify code</Button>
    </form>}
    <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel verification</Button>
  </div>
}

export default function AdminAccountControls({ actor, actorRole, target, restriction, onUpdated }) {
  const [operation, setOperation] = useState(null)
  const [hours, setHours] = useState('24')
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(false)
  const operationId = useRef(null)
  if (actorRole!=='owner' || target.uid===actor.id || target.role==='owner') return null
  async function apply(event) {
    event.preventDefault()
    if (pending.current || challenge) return
    if (!['suspended','banned','cleared'].includes(operation) ||
        (restriction?.status==='unconfirmed' || restriction?.status?.startsWith('pending_')) || (operation==='cleared' && !restriction) || (operation!=='cleared' && restriction?.status==='banned') ||
        (operation==='suspended' && (!Number.isSafeInteger(Number(hours)) || Number(hours)<1 || Number(hours)>720))) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      operationId.current ||= crypto.randomUUID()
      const result=await accountControlRequest(actor.id,{target:target.uid,action:operation,hours:operation==='suspended'?Number(hours):null,requestId:operationId.current})
      if(result?.status!==operation||result?.confirmed!==true||result?.scope!=='native-provider-and-revocation-transaction')throw new Error('Unconfirmed action')
      operationId.current=null
      setNotice(operation==='cleared' ? 'Provider unban confirmed. Old-session revocation committed; a fresh sign-in is required.' : operation==='banned' ? 'Provider ban confirmed; existing-session revocation committed.' : 'Provider suspension confirmed; existing-session revocation committed.')
      setOperation(null)
      onUpdated()
    } catch (failure) {
      if (failure?.code==='PT428') setChallenge(true)
      else {
        setError(failure?.code==='PT429' ? 'Too many account changes. Wait a minute and try again.' : 'Not confirmed. The account may still be able to sign in or use Active Devices. Do not retry until the current status is reconciled.')
        if(failure?.code!=='PT429') { setOperation(null); onUpdated() }
      }
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const unresolved=restriction?.status==='unconfirmed' || restriction?.status?.startsWith('pending_')
  const blocked = restriction?.status==='banned' || restriction?.status==='suspended'
  const label = operation==='banned' ? 'Ban indefinitely' : operation==='cleared' ? 'Unblock account' : 'Suspend account'
  const actionStyle = 'inline-flex min-h-11 items-center justify-center rounded-full border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 motion-safe:active:scale-[.97]'
  function choose(next) {
    operationId.current=null
    setOperation(next)
    setError('')
    setNotice('')
  }
  return <section aria-label={`Moderate ${target.displayName}`} className="min-w-56 max-w-80 space-y-2 text-left">
    <p className="text-xs font-semibold" role="status">{unresolved ? 'Not confirmed: provider reconciliation required. Account access may still be possible.' : blocked ? (restriction.status==='banned' ? 'Provider ban active' :
      `Suspended until ${new Date(restriction.expires_at).toLocaleString()}`) : 'Not restricted'}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={actionStyle + ' border-amber-700/30 bg-amber-50 text-amber-900'} disabled={busy || challenge || unresolved || restriction?.status==='banned'}
        aria-pressed={operation==='suspended'} onClick={() => choose('suspended')}>{restriction?.status==='suspended'?'Adjust suspension':'Suspend'}</button>
      <button type="button" className={actionStyle + ' border-red-700/30 bg-red-50 text-red-800'} disabled={busy || challenge || unresolved || restriction?.status==='banned'}
        aria-pressed={operation==='banned'} onClick={() => choose('banned')}>Ban</button>
      {blocked && <button type="button" className={actionStyle + ' border-black/20 bg-white text-[#252421]'} disabled={busy || challenge}
        aria-pressed={operation==='cleared'} onClick={() => choose('cleared')}>Unblock</button>}
    </div>
    <Alert>{error}</Alert>
    <Alert kind="info">{notice}</Alert>
    {challenge && <RecheckCode userId={actor.id} onCancel={() => setChallenge(false)}
      onVerified={() => { setChallenge(false); setNotice('Browser verified. Review and confirm the action again.') }} />}
    {operation && <form className="space-y-3 rounded-xl border border-black/10 bg-white p-3" onSubmit={event => void apply(event)}>
      <p className="font-semibold">{label}: {target.displayName}</p>
      <p className="break-all text-xs text-[#68645e]">{target.email}</p>
      <p className="text-xs leading-relaxed">{operation==='cleared' ? 'Restores access after a fresh sign-in.' :
        operation==='banned' ? 'Blocks new provider sign-ins and commits revocation of existing sessions. An in-flight sign-in may leave a concurrent device session.' :
        'Blocks new provider sign-ins for this duration and revokes existing sessions. An in-flight sign-in may leave a concurrent device session.'}</p>
      {operation==='suspended' && <label className="block">Duration (hours, 1–720)
        <input className="mt-1 block min-h-11 w-full rounded-md border px-2" type="number" min="1" max="720" step="1" required value={hours}
          disabled={busy || challenge} onChange={event => { setHours(event.target.value); operationId.current=null }} />
      </label>}
      <Button type="submit" busy={busy} disabled={challenge || (operation==='cleared' && !blocked)}>Confirm {operation==='banned' ? 'ban' : operation==='cleared' ? 'unblock' : 'suspension'}</Button>
      <Button variant="secondary" disabled={busy || challenge} onClick={() => choose(null)}>Cancel</Button>
    </form>}
  </section>
}
