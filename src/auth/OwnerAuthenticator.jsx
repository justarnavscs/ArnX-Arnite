import { useEffect, useRef, useState } from 'react'
import { authResult, supabase } from '../lib/supabase'
import { Alert, Button, Field } from './ui'
import { confirmAuthenticatorEnrollmentSession, ownerAuthenticatorMessage, readVerifiedAuthenticatorSession, readOwnerAuthenticator, safeEnrollmentDisplay } from './owner-authenticator.js'

export default function OwnerAuthenticator({ userId, allowEnrollment = true, requireBackupAcknowledgment = false }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="space-y-4 rounded-2xl border border-black/10 bg-white/60 p-5" aria-labelledby="owner-mfa-heading">
      <h2 id="owner-mfa-heading" className="text-lg font-bold">Two-step verification</h2>
      <Button variant="secondary" aria-expanded={open} aria-controls="owner-mfa-settings"
        onClick={() => setOpen((value) => !value)}>{open ? 'Close authenticator settings' : 'Manage authenticator app'}</Button>
      <div id="owner-mfa-settings" hidden={!open}>
        {open && <AuthenticatorSettings userId={userId} allowEnrollment={allowEnrollment} requireBackupAcknowledgment={requireBackupAcknowledgment} />}
      </div>
    </section>
  )
}

export function RecoveryAuthenticator({ userId, onVerified }) {
  return <AuthenticatorSettings userId={userId} allowEnrollment={false} recovery onVerified={onVerified} />
}

function AuthenticatorSettings({ userId, allowEnrollment, requireBackupAcknowledgment = false, recovery = false, onVerified }) {
  const auth = supabase.auth
  const live = useRef(false)
  const operation = useRef(false)
  const [state, setState] = useState({ status: 'loading' })
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState(null)
  const [code, setCode] = useState('')
  const [factorChoice, setFactorChoice] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [backupAcknowledged, setBackupAcknowledged] = useState(false)

  useEffect(() => {
    live.current = true
    let active = true
    readOwnerAuthenticator(auth, userId).then(
      (snapshot) => { if (active) setState({ status: 'ready', ...snapshot }) },
      (failure) => {
        if (active) {
          setState({ status: 'error' })
          setError(ownerAuthenticatorMessage(failure, 'Couldn’t check authenticator settings. Try again.'))
        }
      },
    )
    return () => { active = false; live.current = false }
  }, [auth, userId, revision])

  function closeFlow() {
    setFlow(null)
    setCode('')
    setNotice('')
    setError('')
  }

  async function run(action, fallback) {
    if (operation.current) return
    operation.current = true
    setBusy(true)
    setNotice('')
    setError('')
    try {
      await action()
    } catch (failure) {
      if (live.current) setError(ownerAuthenticatorMessage(failure, fallback))
    } finally {
      operation.current = false
      if (live.current) setBusy(false)
    }
  }

  function enroll(backup = false) {
    return run(async () => {
      const snapshot = await readOwnerAuthenticator(auth, userId)
      if (!live.current) return
      if (!allowEnrollment || recovery || (!backup && requireBackupAcknowledgment && !backupAcknowledged)) return
      if (backup ? (snapshot.level !== 'aal2' || snapshot.verified.length !== 1) : snapshot.verified.length > 0) {
        setState({ status: 'ready', ...snapshot })
        setNotice(backup ? 'Verify this browser before adding a separate backup authenticator.' : 'An authenticator app is already set up.')
        return
      }
      const enrollment = authResult(await auth.mfa.enroll({ factorType: 'totp', issuer: 'Arnite', ...(backup ? { friendlyName: 'Backup authenticator' } : {}) }))
      if (!live.current) return
      await confirmAuthenticatorEnrollmentSession(auth, userId)
      await readVerifiedAuthenticatorSession(auth, userId)
      if (!live.current) return
      const display = safeEnrollmentDisplay(enrollment)
      if (!display) throw Object.assign(new Error('No usable authenticator setup details'), { code: 'arnite_mfa_setup_details_unavailable' })
      setCode('')
      setFlow({ mode: 'enroll', backup, ...display })
    }, 'Couldn’t set up an authenticator app. Try again.')
  }

  async function submit(event) {
    event.preventDefault()
    if (!flow || busy || !/^\d{6}$/.test(code) || (flow.mode === 'enroll' && !flow.qr && !flow.setupKey)) return
    await run(async () => {
      await readVerifiedAuthenticatorSession(auth, userId)
      if (!live.current) return
      try {
        authResult(await auth.mfa.challengeAndVerify({ factorId: flow.id, code }))
      } finally {
        if (live.current) setCode('')
      }
      if (!live.current) return
      setFlow(null)
      // A successful HTTP response alone is not proof this browser's session was elevated.
      const snapshot = await readOwnerAuthenticator(auth, userId)
      if (!live.current) return
      setState({ status: 'ready', ...snapshot })
      if (snapshot.level !== 'aal2' || !snapshot.verified.some(({ id }) => id === flow.id)) {
        setError('The code was accepted, but Arnite couldn’t confirm two-step verification for this session. Close and reopen these settings before trying again.')
        return
      }
      setNotice(flow.mode === 'enroll'
        ? 'Authenticator app added. Two-step verification is confirmed for this browser session.'
        : 'Two-step verification is confirmed for this browser session.')
      if (recovery && flow.mode === 'challenge') onVerified?.()
    }, 'Couldn’t confirm two-step verification. Check your authenticator app and try again.')
  }

  async function copySetupKey() {
    if (!flow?.setupKey) return
    try {
      await navigator.clipboard.writeText(flow.setupKey)
      if (live.current) setNotice('Setup key copied. Paste it only into your authenticator app, then clear your clipboard.')
    } catch {
      if (live.current) setError(flow.qr
        ? 'Couldn’t copy the setup key. You can scan the QR code from another device instead.'
        : 'Couldn’t copy the setup key. Allow clipboard access for Arnite and try Copy again. If that isn’t available, restart setup in a regular browser.')
    }
  }

  if (state.status === 'loading') return <p className="text-sm">Checking authenticator settings…</p>
  const available = state.status === 'ready'
  const factorId = state.verified?.some(({ id }) => id === factorChoice) ? factorChoice : state.verified?.[0]?.id
  return (
    <div className="space-y-4 text-sm">
      <Alert>{error}</Alert>
      <Alert kind="info">{notice}</Alert>
      {!available && <Button variant="secondary" onClick={() => {
        setState({ status: 'loading' })
        setError('')
        setRevision((value) => value + 1)
      }}>Retry authenticator status</Button>}

      {available && !flow && <>
        {recovery ? <p>Verify a code from your existing authenticator or your separate backup app. Email recovery alone cannot change the password of an authenticator-protected account. No available factor? Do not repeatedly request reset emails.</p> : <p>Pair an authenticator app to verify this browser with a separate six-digit code. Enrollment is optional. Arnite does not yet require that code at every login or for every sensitive action.</p>}
        {state.level === 'aal2' && <p><strong>This browser session is verified at the higher assurance level.</strong></p>}
        {!factorId && <>
          {recovery ? <Alert>No verified authenticator is available for this recovery. Start again or use an existing independent recovery method.</Alert> : <p>No authenticator app is set up. Setting one up may sign you out on other devices. Email alone cannot recover a lost authenticator: prepare a separate backup app or the authenticator’s securely supported backup first.</p>}
          {!recovery && allowEnrollment && requireBackupAcknowledgment && <div className="space-y-2 rounded-xl border border-amber-800/25 p-3"><p><strong>Before setup:</strong> Prepare an independent backup device. Losing every verified authenticator can lock you out even if you can receive email. Your account role will not change automatically.</p><label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={backupAcknowledged} onChange={(event) => setBackupAcknowledged(event.target.checked)} />I have an independent backup device ready.</label></div>}
          {!recovery && allowEnrollment && <Button busy={busy} disabled={requireBackupAcknowledgment && !backupAcknowledged} onClick={() => enroll(false)}>Set up an authenticator app</Button>}
          {!recovery && !allowEnrollment && <p>New authenticator enrollment is not available to this account yet.</p>}
        </>}
        {factorId && <>
          {state.level !== 'aal2' ? <p>Your authenticator app is set up, but this browser session has not completed two-step verification.</p> : <p>You can confirm a fresh code from your authenticator again when a sensitive action requires it.</p>}
          {!recovery && allowEnrollment && state.verified.length === 1 && <div className="space-y-2 rounded-xl border border-amber-800/25 p-3"><p><strong>Set up a separate backup authenticator.</strong> If you lose your only factor, password reset by email will not recover your account. Save a second authenticator on an independent device, not just another app on the same phone.</p>{state.level === 'aal2' && <Button variant="secondary" busy={busy} onClick={() => enroll(true)}>Add backup authenticator</Button>}</div>}
          {!recovery && state.verified.length > 1 && <p><strong>Multiple verified authenticators:</strong> Keep at least one securely available independently of your primary device.</p>}
          {!recovery && requireBackupAcknowledgment && state.verified.length > 1 && <p>Two verified factors are recorded. Keep your backup on a separate device. This does not grant Co-owner access; the original Owner must separately authorize any promotion.</p>}
          {state.verified.length > 1 && <div>
            <label htmlFor="owner-mfa-factor" className="font-semibold">Authenticator app</label>
            <select id="owner-mfa-factor" className="mt-1 block min-h-11 w-full rounded-lg border border-black/15 bg-white px-3"
              value={factorId} onChange={(event) => setFactorChoice(event.target.value)}>
              {state.verified.map(({ id, label }, index) => <option value={id} key={id}>{label || `Authenticator app ${index + 1}`}</option>)}
            </select>
          </div>}
          <Button onClick={() => { setError(''); setNotice(''); setFlow({ mode: 'challenge', id: factorId }) }}>{state.level === 'aal2' ? 'Verify a fresh code' : 'Verify this browser'}</Button>
        </>}
      </>}

      {flow && <form className="space-y-4" noValidate onSubmit={submit}>
        {flow.mode === 'enroll' && <>
          {flow.backup && <p>Scan this only on your separate backup device. Do not replace the existing entry or delete the primary factor.</p>}
          <p>Keep these setup details private: anyone with them can generate your codes.</p>
          {flow.qr ? <>
            <p>Scan this QR code with your authenticator app.</p>
            <img src={flow.qr} alt="Scan in your authenticator app" width="192" height="192"
              draggable={false} className="mx-auto size-48 max-w-full bg-white p-2"
              onError={() => setFlow((current) => current?.id === flow.id ? { ...current, qr: null } : current)} />
          </> : flow.setupKey ? (
            <Alert kind="info">The QR image isn’t available. In your authenticator app, choose Enter a setup key, name it Arnite, and select Time-based. Copy the key below, then enter the app’s six-digit code here.</Alert>
          ) : (
            <Alert>Couldn’t open the QR image and no setup key is available. No authenticator was verified. Close this panel and try again in a regular browser.</Alert>
          )}
          {flow.setupKey && <Button variant="secondary" onClick={copySetupKey}>Copy setup key</Button>}
        </>}
        <Field label="Six-digit authenticator code" id="owner-mfa-code" type="password" inputMode="numeric"
          autoComplete="one-time-code" maxLength={6} value={code} required
          onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} />
        <Button type="submit" busy={busy} disabled={code.length !== 6 || (flow.mode === 'enroll' && !flow.qr && !flow.setupKey)}>Verify authenticator code</Button>
        <Button variant="secondary" disabled={busy} onClick={closeFlow}>{flow.mode === 'enroll' ? 'Hide setup without verifying' : 'Cancel verification'}</Button>
      </form>}
    </div>
  )
}
