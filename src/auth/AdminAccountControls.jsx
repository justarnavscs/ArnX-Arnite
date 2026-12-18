import { useEffect, useRef, useState } from 'react'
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
  const label = 'account-control-code-' + userId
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
  const [operation, setOperation] = useState('suspended')
  const [hours, setHours] = useState('24')
  const [nextRole, setNextRole] = useState(target.role)
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = useRef(false)
  if (target.uid===actor.id || (!isCreator && target.role==='owner') || (actorRole==='admin' && !ORDINARY.includes(target.role))) return null
  const roles = actorRole==='admin' ? ORDINARY : ['admin','moderator','commenter','viewer',...(isCreator ? ['owner'] : [])]
  async function apply(event, changeRole) {
    event.preventDefault()
    if (pending.current || challenge) return
    const label = changeRole ? `Change this account’s role to ${ROLE_LABEL[nextRole]}?` :
      operation==='banned' ? 'Ban this account until an authorized person lifts the ban?' :
      operation==='cleared' ? 'Lift the account restriction? The person will need to log in again.' :
      `Suspend this account for ${hours} hours and sign it out?`
    if (!window.confirm(label)) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (changeRole) authResult(await supabase.rpc('arnite_set_role', { target: target.uid, new_role: nextRole }))
      else authResult(await supabase.rpc('arnite_restrict_account', {
        p_target: target.uid, p_operation: operation, p_hours: operation==='suspended' ? Number(hours) : null,
      }))
      setNotice('Account controls updated.')
      onUpdated()
    } catch (failure) {
      if (failure?.code==='PT428') setChallenge(true)
      else setError(failure?.code==='PT429' ? 'Too many account changes. Wait a minute and try again.' : 'This change was not confirmed. Check the current account status before retrying.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <details className="min-w-52 max-w-80 text-left">
    <summary className="cursor-pointer py-2 font-semibold underline">Manage account</summary>
    <div className="space-y-3 rounded-xl border bg-white p-3">
      {restriction && <p role="status">{restriction.status==='banned' ? 'Banned indefinitely' :
        `Suspended until ${new Date(restriction.expires_at).toLocaleString()}`}</p>}
      <Alert>{error}</Alert>
      <Alert kind="info">{notice}</Alert>
      {challenge && <RecheckCode userId={actor.id} onCancel={() => setChallenge(false)}
        onVerified={() => { setChallenge(false); setNotice('Browser verified. Review and confirm the action again.') }} />}
      <form className="space-y-2" onSubmit={event => void apply(event, false)}>
        <label className="block">Account action
          <select className="mt-1 block min-h-11 w-full rounded-md border px-2" value={operation}
            disabled={busy || challenge} onChange={event => setOperation(event.target.value)}>
            <option value="suspended">Temporary suspension</option>
            <option value="banned">Indefinite ban</option>
            <option value="cleared" disabled={!restriction}>Lift restriction</option>
          </select>
        </label>
        {operation==='suspended' && <label className="block">Duration
          <select className="mt-1 block min-h-11 w-full rounded-md border px-2" value={hours}
            disabled={busy || challenge} onChange={event => setHours(event.target.value)}>
            <option value="1">1 hour</option><option value="24">1 day</option><option value="168">7 days</option>
            <option value="720">30 days</option>
          </select>
        </label>}
        <Button type="submit" busy={busy} disabled={challenge || (operation==='cleared' && !restriction)}>Confirm account action</Button>
      </form>
      <form className="space-y-2" onSubmit={event => void apply(event, true)}>
        <label className="block">Account role
          <select className="mt-1 block min-h-11 w-full rounded-md border px-2" value={nextRole}
            disabled={busy || challenge} onChange={event => setNextRole(event.target.value)}>
            {roles.map(value => <option key={value} value={value}>{ROLE_LABEL[value]}</option>)}
          </select>
        </label>
        <Button type="submit" busy={busy} disabled={challenge || nextRole===target.role || !roles.includes(nextRole)}>Confirm role change</Button>
      </form>
    </div>
  </details>
}
