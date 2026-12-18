import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Field } from '../auth/ui'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { ownerAuthenticatorMessage, readOwnerAuthenticator } from '../auth/owner-authenticator.js'

async function currentSession(auth, userId) {
  const { claims } = authResult(await auth.getClaims()) ?? {}
  if (claims?.sub !== userId || !claims?.session_id || claims?.role !== 'authenticated' ||
      !['aal1', 'aal2'].includes(claims.aal)) {
    throw Object.assign(new Error('Session changed'), { code: 'arnite_mfa_session_changed' })
  }
  return claims
}

export default function PushStepUp({ userId, onVerified, onCancel, purpose = 'send' }) {
  const auth = supabase.auth
  const [factors, setFactors] = useState(null)
  const [factor, setFactor] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const heading = useRef(null)
  const live = useRef(false)
  useEffect(() => heading.current?.focus(), [])
  const operation = useRef(false)

  useEffect(() => {
    live.current = true
    let active = true
    async function load() {
      try {
        const { verified } = await readOwnerAuthenticator(auth, userId)
        if (active) { setFactors(verified); setFactor(verified[0]?.id ?? '') }
      } catch (failure) {
        if (active) setError(ownerAuthenticatorMessage(failure, 'Couldn’t check the available authenticator apps.'))
      }
    }
    void load()
    return () => { active = false; live.current = false }
  }, [auth, userId, retry])

  async function submit(event) {
    event.preventDefault()
    if (operation.current || !/^\d{6}$/.test(code) || !factors?.some(({ id }) => id === factor)) return
    operation.current = true
    setBusy(true)
    setError('')
    try {
      const prior = await currentSession(auth, userId)
      if (!live.current) return
      authResult(await auth.mfa.challengeAndVerify({ factorId: factor, code }))
      if (!live.current) return
      const after = await currentSession(auth, userId)
      if (after.session_id !== prior.session_id || after.aal !== 'aal2') {
        throw Object.assign(new Error('Session changed'), { code: 'arnite_mfa_session_changed' })
      }
      if (live.current) onVerified()
    } catch (failure) {
      if (live.current) setError(ownerAuthenticatorMessage(failure, 'Couldn’t verify this browser. Check the latest code and try again.'))
    } finally {
      operation.current = false
      if (live.current) { setCode(''); setBusy(false) }
    }
  }

  const changingRole = purpose === 'role'
  return <section className="space-y-4 rounded-2xl border border-black/15 bg-white/80 p-4" aria-labelledby="push-step-up">
    <h2 id="push-step-up" className="font-bold" ref={heading} tabIndex={-1}>{changingRole ? 'Verify before changing a role' : 'Verify before sending'}</h2>
    <p className="text-sm">Use a fresh code from your Arnite authenticator. {changingRole ? 'Verification does not change the role.' : 'Verification does not send the notification.'}</p>
    <Alert>{error}</Alert>
    {!factors && !error && <p role="status" className="text-sm">Checking authenticator apps…</p>}
    {!factors && error && <Button variant="secondary" onClick={() => { setError(''); setRetry(value => value + 1) }}>Check again</Button>}
    {factors?.length === 0 && <p className="text-sm">No verified authenticator found. Visit <Link href="/account" className="underline">your account</Link> to set one up. Your normal login is unchanged.</p>}
    {factors?.length > 0 && <form className="space-y-3" onSubmit={submit}>
      {factors.length > 1 && <label className="block text-sm">Authenticator app
        <select className="ml-2 min-h-11 rounded-lg border px-2" value={factor} disabled={busy}
          onChange={event => setFactor(event.target.value)}>
          {factors.map(({ id, label }, index) => <option key={id} value={id}>{label || `Authenticator app ${index + 1}`}</option>)}
        </select>
      </label>}
      <Field label="Six-digit authenticator code" id="push-step-up-code" type="password" inputMode="numeric"
        autoComplete="one-time-code" maxLength={6} value={code} required disabled={busy}
        onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} />
      <Button type="submit" busy={busy} disabled={code.length !== 6}>Verify code</Button>
    </form>}
    <Button variant="secondary" disabled={busy} onClick={onCancel}>Cancel verification</Button>
  </section>
}
