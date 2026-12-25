import { useEffect, useId, useRef, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { ownerAuthenticatorMessage, readOwnerAuthenticator } from './owner-authenticator.js'
import { Alert, Button, Field } from './ui'
import { accountControlRequest } from './account-control-client.js'


export function RecheckCode({ userId, onVerified, onCancel }) {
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
      if (active.current) onVerified(after)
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

export function AccountActionDialog({ title, busy, onCancel, restoreFocus, children }) {
  const dialog = useRef(null)
  const titleId = useId()
  useEffect(() => {
    const node = dialog.current
    const trigger = restoreFocus.current
    if (!node?.open) node?.showModal()
    return () => {
      if (node?.open) node.close()
      if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true })
    }
  }, [restoreFocus])
  return <dialog ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}
    className="fixed inset-0 m-auto max-h-[calc(100dvh_-_1.5rem)] w-[calc(100%_-_1.5rem)] max-w-md overflow-y-auto overscroll-contain rounded-3xl border border-black/15 bg-[#fffdfa] p-0 text-[#252421] shadow-2xl backdrop:bg-black/45">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-black/10 bg-[#fffdfa] px-4 py-2">
      <h2 id={titleId} className="min-w-0 break-words text-base font-semibold">{title}</h2>
      <button type="button" aria-label="Close account action" disabled={busy}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-black/12 text-xl focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50" onClick={onCancel}>×</button>
    </div>
    <div className="space-y-3 p-4">{children}</div>
  </dialog>
}

export default function AdminAccountControls({ actor, actorRole, target, restriction, onUpdated, mode='canary', serverAuthorized=false }) {
  const [operation, setOperation] = useState(null)
  const [hours, setHours] = useState('24')
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(false)
  const operationId = useRef(null)
  const restoreFocus = useRef(null)
  if ((actorRole!=='owner' && !(mode==='general' && serverAuthorized && ['admin','co_owner','managing_director'].includes(actorRole) && import.meta.env.VITE_ARNITE_STAFF_MODERATION_ENABLED==='true')) || target.uid===actor.id || target.role==='owner' || (mode==='general'&&!['viewer','commenter'].includes(target.role)&&!(serverAuthorized && import.meta.env.VITE_ARNITE_STAFF_MODERATION_ENABLED==='true'))) return null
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
      const result=await accountControlRequest(actor.id,{target:target.uid,action:operation,hours:operation==='suspended'?Number(hours):null,requestId:operationId.current},mode)
      if(result?.status!==operation||result?.confirmed!==true||result?.scope!==(mode==='general'?'native-provider-and-existing-session-revocation':'native-provider-and-revocation-transaction'))throw new Error('Unconfirmed action')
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
  const label = operation==='banned' ? 'Ban indefinitely' : operation==='cleared' ? 'Unblock account' : restriction?.status==='suspended' ? 'Adjust suspension' : 'Suspend account'
  const actionStyle = 'inline-flex min-h-11 items-center justify-center rounded-full border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 motion-safe:active:scale-[.97]'
  function choose(next, event) {
    if (next && event) restoreFocus.current=event.currentTarget
    operationId.current=null
    setOperation(next)
    setError('')
    setNotice('')
  }
  return <section aria-label={`Moderate ${target.displayName}`} className="max-w-[calc(100vw_-_4rem)] space-y-1.5 text-left md:max-w-none md:space-y-1">
    <p className="text-xs font-semibold" role="status">{unresolved ? 'Not confirmed: provider reconciliation required. Account access may still be possible.' : blocked ? (restriction.status==='banned' ? 'Provider ban active' :
      `Suspended until ${new Date(restriction.expires_at).toLocaleString()}`) : 'Not restricted'}</p>
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={actionStyle + ' border-amber-700/30 bg-amber-50 text-amber-900'} disabled={busy || challenge || unresolved || restriction?.status==='banned'}
        aria-pressed={operation==='suspended'} onClick={event => choose('suspended',event)}>{restriction?.status==='suspended'?'Adjust suspension':'Suspend'}</button>
      <button type="button" className={actionStyle + ' border-red-700/30 bg-red-50 text-red-800'} disabled={busy || challenge || unresolved || restriction?.status==='banned'}
        aria-pressed={operation==='banned'} onClick={event => choose('banned',event)}>Ban</button>
      {blocked && <button type="button" className={actionStyle + ' border-black/20 bg-white text-[#252421]'} disabled={busy || challenge}
        aria-pressed={operation==='cleared'} onClick={event => choose('cleared',event)}>Unblock</button>}
    </div>
    {!operation && <><Alert>{error}</Alert><Alert kind="info">{notice}</Alert></>}
    {operation && <AccountActionDialog title={label+': '+target.displayName} busy={busy} restoreFocus={restoreFocus} onCancel={() => { if (!busy) { setChallenge(false); choose(null) } }}>
    <Alert>{error}</Alert><Alert kind="info">{notice}</Alert>
    {challenge && <RecheckCode userId={actor.id} onCancel={() => setChallenge(false)}
      onVerified={() => { setChallenge(false); setNotice('Browser verified. Review and confirm the action again.') }} />}
    <form className="space-y-3" onSubmit={event => void apply(event)}>
      <p className="break-all text-xs text-[#68645e]">{target.email}</p>
      <p className="text-xs leading-relaxed">{operation==='cleared' ? 'Restores access after a fresh sign-in.' :
        operation==='banned' ? 'Blocks new provider sign-ins and commits revocation of existing sessions. Staff restrictions also deny direct application access once the server-side fence is active.' :
        'Blocks new provider sign-ins for this duration and revokes existing sessions. An in-flight sign-in may leave a concurrent device session.'}</p>
      {mode==='general' && <p className="rounded-xl border border-amber-700/25 bg-amber-50 p-2 text-xs leading-relaxed">Native provider restriction only. Preissued JWTs may still access direct APIs until expiry. Concurrent sign-ins or unconfirmed provider actions can leave device access possible.</p>}
      {operation==='suspended' && <div className="space-y-2"><label className="block text-sm font-semibold">Duration (hours, 1–720)
        <input className="mt-1 block min-h-11 w-full rounded-md border px-2" type="number" min="1" max="720" step="1" required value={hours}
          disabled={busy || challenge} onChange={event => { setHours(event.target.value); operationId.current=null }} />
      </label><div role="group" aria-label="Quick duration options" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['1','1 hour'],['24','1 day'],['168','7 days'],['720','30 days']].map(([value,text]) => <button type="button" key={value} disabled={busy || challenge} aria-pressed={hours===value} className="min-h-11 rounded-xl border border-black/15 px-2 text-xs font-semibold aria-pressed:bg-[#e8dcc8] focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => { setHours(value); operationId.current=null }}>{text}</button>)}
      </div></div>}
      <div className="grid grid-cols-2 gap-2">
      <Button type="submit" busy={busy} disabled={challenge || (operation==='cleared' && !blocked)}>Confirm {operation==='banned' ? 'ban' : operation==='cleared' ? 'unblock' : 'suspension'}</Button>
      <Button variant="secondary" disabled={busy || challenge} onClick={() => choose(null)}>Cancel</Button>
      </div>
    </form></AccountActionDialog>}
  </section>
}
