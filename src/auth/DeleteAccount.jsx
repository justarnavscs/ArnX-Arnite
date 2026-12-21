import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { navigate } from '../lib/route'
import { Alert, Button, Field } from './ui'

const UI_ENABLED = import.meta.env.VITE_ARNITE_ACCOUNT_DELETION === 'true'

async function deletionRequest(expectedUserId, input) {
  const { data, error } = await supabase.auth.getSession()
  if (error || data?.session?.user?.id !== expectedUserId || !data.session?.access_token) {
    throw new Error('Sign in again to continue.')
  }
  const result = await fetch('/api/account-deletion', {
    method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'omit',
    headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const body = await result.json()
  if (!result.ok) {
    if (result.status === 429) throw new Error('Too many attempts. Wait before trying again.')
    if (result.status === 401) throw new Error('Sign in again to continue.')
    if (input.action === 'verify' && result.status === 400) throw new Error('Verification was not confirmed. Check the code.')
    throw new Error('Account deletion is unavailable.')
  }
  return body
}

export default function DeleteAccount({ userId, role, logout }) {
  const [phase, setPhase] = useState('closed')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [intentId, setIntentId] = useState('')
  const [proofId, setProofId] = useState('')
  const [code, setCode] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const submitting = useRef(false)
  if (!UI_ENABLED || (role !== 'commenter' && role !== 'viewer')) return null

  async function send(input, succeeded, fallback) {
    if (submitting.current) return
    submitting.current = true
    setError('')
    setBusy(true)
    try {
      const data = await deletionRequest(userId, input)
      succeeded(data)
    } catch (error) {
      if (fallback) { setPhase(fallback); setProofId(''); setConfirmation('') }
      else setError(error instanceof Error && [
        'Too many attempts. Wait before trying again.',
        'Sign in again to continue.',
        'Account deletion is unavailable.',
        'Verification was not confirmed. Check the code.',
      ].includes(error.message) ? error.message : 'Account deletion is unavailable.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function requestChallenge() {
    void send({ action: 'start' }, data => {
      if (typeof data.intentId !== 'string') throw new Error()
      setIntentId(data.intentId)
      setPhase('verify')
    })
  }

  function verify(event) {
    event.preventDefault()
    if (!/^\d{6}$/.test(code)) return
    const enteredCode = code
    setCode('')
    void send({ action: 'verify', intentId, code: enteredCode }, data => {
      if (typeof data.proofId !== 'string') throw new Error()
      setProofId(data.proofId)
      setIntentId('')
      setPhase('confirm')
    })
  }

  function finalize(event) {
    event.preventDefault()
    if (!proofId || confirmation !== 'DELETE') return
    void send({ action: 'finalize', proofId, confirm: 'DELETE' }, data => {
      if (data.deleted !== true) throw new Error()
      setProofId('')
      setPhase('deleted')
    }, 'uncertain')
  }

  const cancel = () => {
    setError(''); setCode(''); setConfirmation(''); setProofId(''); setIntentId(''); setPhase('closed')
  }
  return (
    <section className="space-y-4 rounded-2xl border border-black/15 bg-white/80 p-6"
      aria-labelledby="deletion-heading" aria-busy={busy}>
      <h2 id="deletion-heading" className="font-bold">Delete account</h2>
      {phase === 'closed' && <Button variant="secondary" onClick={() => setPhase('review')}>Review account deletion</Button>}
      {phase === 'review' && <>
        <p className="text-sm leading-6">This permanently deletes your profile, comments, and likes, and signs out all sessions. You can’t create an account with the same verified email or GitHub identity for 30 days. Newsletter subscriptions are managed separately.</p>
        <Button busy={busy} onClick={requestChallenge}>Verify with authenticator</Button>
      </>}
      {phase === 'verify' && <form className="space-y-3" onSubmit={verify}>
        <Field id="delete-account-code" label="Authenticator code" value={code} type="text" inputMode="numeric"
          autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
          onChange={event => setCode(event.target.value)} />
        <Button type="submit" busy={busy} disabled={!/^\d{6}$/.test(code)}>Verify code</Button>
      </form>}
      {phase === 'confirm' && <form className="space-y-3" onSubmit={finalize}>
        <p className="text-sm leading-6">Deleting your account can’t be undone. Type DELETE to confirm.</p>
        <Field id="delete-account-confirmation" label="Confirmation" value={confirmation} autoComplete="off"
          maxLength={6} required onChange={event => setConfirmation(event.target.value)} />
        <Button type="submit" busy={busy} disabled={confirmation !== 'DELETE'}>Permanently delete my account</Button>
      </form>}
      {['review', 'verify', 'confirm'].includes(phase) && <Button variant="secondary" disabled={busy} onClick={cancel}>Cancel</Button>}
      {phase === 'uncertain' && <Alert>Deletion wasn’t confirmed. Don’t submit it again. Refresh your account status before taking another action.</Alert>}
      {phase === 'deleted' && <>
        <Alert kind="info">Your account was deleted.</Alert>
        <Button onClick={() => { void Promise.resolve(logout()).catch(() => {}).finally(() => navigate('/', { replace: true })) }}>Back to Arnite</Button>
      </>}
      <Alert>{error}</Alert>
    </section>
  )
}
