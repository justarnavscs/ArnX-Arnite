import { useEffect, useId, useRef, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { ownerAuthenticatorMessage, readOwnerAuthenticator } from './owner-authenticator.js'
import { Alert, Button, Field } from './ui'

const ORDINARY = ['commenter', 'viewer']
const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', moderator: 'Moderator', commenter: 'Commenter', viewer: 'Viewer' }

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

export default function AdminAccountControls({ actor, actorRole, isCreator, target, restriction, onUpdated }) {
  const [operation, setOperation] = useState(null)
  const [hours, setHours] = useState('24')
  const [nextRole, setNextRole] = useState(target.role)
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(false)
  if (!['owner','admin'].includes(actorRole) || target.uid===actor.id || (!isCreator && target.role==='owner') || (actorRole==='admin' && !ORDINARY.includes(target.role))) return null
  const roles = actorRole==='admin' ? ORDINARY : ['admin','moderator','commenter','viewer',...(isCreator ? ['owner'] : [])]
  async function apply(event, changeRole) {
    event.preventDefault()
    if (pending.current || challenge) return
    if (changeRole && operation) return
    if (changeRole) {
      if (!roles.includes(nextRole) || nextRole===target.role ||
          !window.confirm(`Change this account’s role to ${ROLE_LABEL[nextRole]}?`)) return
    } else if (!['suspended','banned','cleared'].includes(operation) ||
        (operation==='cleared' && !restriction) || (operation!=='cleared' && restriction?.status==='banned')) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (changeRole) authResult(await supabase.rpc('arnite_set_role', { target: target.uid, new_role: nextRole }))
      else authResult(await supabase.rpc('arnite_restrict_account', {
        p_target: target.uid, p_operation: operation, p_hours: operation==='suspended' ? Number(hours) : null,
      }))
      setNotice(changeRole ? 'Account role updated.' : operation==='cleared' ? 'Account unblocked. A fresh sign-in is required.' : operation==='banned' ? 'Account banned.' : 'Account suspended.')
      if (!changeRole) setOperation(null)
      onUpdated()
    } catch (failure) {
      if (failure?.code==='PT428') setChallenge(true)
      else setError(failure?.code==='PT429' ? 'Too many account changes. Wait a minute and try again.' : 'This change was not confirmed. Check the current account status before retrying.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const blocked = restriction?.status==='banned' || restriction?.status==='suspended'
  const label = operation==='banned' ? 'Ban indefinitely' : operation==='cleared' ? 'Unblock account' : 'Suspend account'
  const actionStyle = 'inline-flex min-h-11 items-center justify-center rounded-full border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 motion-safe:active:scale-[.97]'
  function choose(next) {
    setOperation(next)
    setError('')
    setNotice('')
  }
  return <section aria-label={`Moderate ${target.displayName}`} className="min-w-56 max-w-80 space-y-2 text-left">
    <p className="text-xs font-semibold" role="status">{blocked ? (restriction.status==='banned' ? 'Banned indefinitely' :
      `Suspended until ${new Date(restriction.expires_at).toLocaleString()}`) : 'Not restricted'}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={actionStyle + ' border-amber-700/30 bg-amber-50 text-amber-900'} disabled={busy || challenge || restriction?.status==='banned'}
        aria-pressed={operation==='suspended'} onClick={() => choose('suspended')}>Suspend</button>
      <button type="button" className={actionStyle + ' border-red-700/30 bg-red-50 text-red-800'} disabled={busy || challenge || restriction?.status==='banned'}
        aria-pressed={operation==='banned'} onClick={() => choose('banned')}>Ban</button>
      {blocked && <button type="button" className={actionStyle + ' border-black/20 bg-white text-[#252421]'} disabled={busy || challenge}
        aria-pressed={operation==='cleared'} onClick={() => choose('cleared')}>Unblock</button>}
    </div>
    <Alert>{error}</Alert>
    <Alert kind="info">{notice}</Alert>
    {challenge && <RecheckCode userId={actor.id} onCancel={() => setChallenge(false)}
      onVerified={() => { setChallenge(false); setNotice('Browser verified. Review and confirm the action again.') }} />}
    {operation && <form className="space-y-3 rounded-xl border border-black/10 bg-white p-3" onSubmit={event => void apply(event, false)}>
      <p className="font-semibold">{label}: {target.displayName}</p>
      <p className="break-all text-xs text-[#68645e]">{target.email}</p>
      <p className="text-xs leading-relaxed">{operation==='cleared' ? 'Restores access after a fresh sign-in.' :
        operation==='banned' ? 'Signs this user out and blocks account access until you unblock them.' :
        'Signs this user out and blocks account access for the selected duration.'}</p>
      {operation==='suspended' && <label className="block">Duration
        <select className="mt-1 block min-h-11 w-full rounded-md border px-2" value={hours}
          disabled={busy || challenge} onChange={event => setHours(event.target.value)}>
          <option value="1">1 hour</option><option value="24">1 day</option><option value="168">7 days</option>
          <option value="720">30 days</option>
        </select>
      </label>}
      <Button type="submit" busy={busy} disabled={challenge || (operation==='cleared' && !blocked)}>Confirm {operation==='banned' ? 'ban' : operation==='cleared' ? 'unblock' : 'suspension'}</Button>
      <Button variant="secondary" disabled={busy || challenge} onClick={() => choose(null)}>Cancel</Button>
    </form>}
    <details>
      <summary className="cursor-pointer py-2 text-xs font-semibold underline">Change role</summary>
      <form className="space-y-2 rounded-xl border bg-white p-3" onSubmit={event => void apply(event, true)}>
        <label className="block">Account role
          <select className="mt-1 block min-h-11 w-full rounded-md border px-2" value={nextRole}
            disabled={busy || challenge || Boolean(operation)} onChange={event => setNextRole(event.target.value)}>
            {roles.map(value => <option key={value} value={value}>{ROLE_LABEL[value]}</option>)}
          </select>
        </label>
        <Button type="submit" busy={busy} disabled={challenge || Boolean(operation) || nextRole===target.role || !roles.includes(nextRole)}>Confirm role change</Button>
      </form>
    </details>
  </section>
}
