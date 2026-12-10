import { useEffect, useState } from 'react'
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth'
import Link from '../components/Link'
import { auth } from '../lib/firebase'
import { useAuth } from './authContext'
import { authMessage } from './errors'
import { Alert, Button, Field, Shell } from './ui'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const continueUrl = () => `${window.location.origin}/account`

function useCooldown(seconds, alreadySent) {
  const [left, setLeft] = useState(alreadySent ? seconds : 0)
  useEffect(() => {
    if (left <= 0) return undefined
    const timer = setTimeout(() => setLeft((value) => value - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])
  return [left, () => setLeft(seconds)]
}

function GoogleButton({ disabled, onError }) {
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    onError('')
    try {
      const provider = new GoogleAuthProvider()
      provider.setCustomParameters({ prompt: 'select_account' })
      await signInWithPopup(auth, provider)
    } catch (error) {
      onError(authMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return <Button variant="secondary" busy={busy} disabled={disabled} onClick={go}>Continue with Google</Button>
}

const Divider = () => (
  <div className="my-6 flex items-center gap-4 text-xs font-bold uppercase tracking-[.2em] text-[#a49b8e]">
    <span className="h-px flex-1 bg-black/10" />or<span className="h-px flex-1 bg-black/10" />
  </div>
)

export function SignIn() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password)
    } catch (err) {
      setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Sign in" subtitle="Welcome back.">
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Alert>{error}</Alert>
        <Field label="Email" id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button type="submit" busy={busy}>Sign in</Button>
      </form>
      <p className="mt-4 text-sm"><Link href="/forgot" className="font-semibold text-[#806342] underline">Forgot your password?</Link></p>
      <Divider />
      <GoogleButton disabled={busy} onError={setError} />
      <p className="mt-8 text-sm text-[#68645e]">New here? <Link href="/signup" className="font-semibold text-[#806342] underline">Create an account</Link></p>
    </Shell>
  )
}

function validateSignUp({ name, email, password, confirm }) {
  if (name.trim().length < 2 || name.trim().length > 60) return 'Enter your name (2–60 characters).'
  if (!EMAIL_RE.test(email.trim())) return 'Enter a valid email address.'
  if (password.length < 10) return 'Password must be at least 10 characters.'
  if (password.length > 128) return 'Password is too long (128 characters maximum).'
  if (password !== confirm) return 'Passwords don’t match.'
  return ''
}

export function SignUp({ onRegistering, onVerificationSent }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    const problem = validateSignUp(form)
    if (problem) return setError(problem)
    setError('')
    setBusy(true)
    onRegistering(true)
    try {
      const { user } = await createUserWithEmailAndPassword(auth, form.email.trim(), form.password)
      await updateProfile(user, { displayName: form.name.trim() })
      await sendEmailVerification(user, { url: continueUrl() })
      onVerificationSent(user.uid)
    } catch (err) {
      setError(authMessage(err))
    } finally {
      onRegistering(false)
      setBusy(false)
    }
  }

  return (
    <Shell title="Create account" subtitle="You’ll confirm your email address before your account is activated.">
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Alert>{error}</Alert>
        <Field label="Name" id="name" autoComplete="name" maxLength={60} required value={form.name} onChange={set('name')} />
        <Field label="Email" id="email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} />
        <Field label="Password (10+ characters)" id="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required value={form.password} onChange={set('password')} />
        <Field label="Confirm password" id="confirm" type="password" autoComplete="new-password" required value={form.confirm} onChange={set('confirm')} />
        <Button type="submit" busy={busy}>Create account</Button>
      </form>
      <Divider />
      <GoogleButton disabled={busy} onError={setError} />
      <p className="mt-8 text-sm text-[#68645e]">Already have an account? <Link href="/signin" className="font-semibold text-[#806342] underline">Sign in</Link></p>
    </Shell>
  )
}

export function Forgot() {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (!EMAIL_RE.test(email.trim())) return setError('Enter a valid email address.')
    setError('')
    setBusy(true)
    try {
      await sendPasswordResetEmail(auth, email.trim(), { url: `${window.location.origin}/signin` })
      setSent(true)
    } catch (err) {
      // Never reveal whether an address is registered.
      if (err?.code === 'auth/user-not-found') setSent(true)
      else setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Reset password" subtitle="We’ll email you a link to choose a new one.">
      {sent ? (
        <Alert kind="info">If an account exists for that address, a reset link is on its way. Check your spam folder too.</Alert>
      ) : (
        <form onSubmit={submit} className="space-y-5" noValidate>
          <Alert>{error}</Alert>
          <Field label="Email" id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" busy={busy}>Send reset link</Button>
        </form>
      )}
      <p className="mt-8 text-sm"><Link href="/signin" className="font-semibold text-[#806342] underline">Back to sign in</Link></p>
    </Shell>
  )
}

export function VerifyEmail({ initiallySent }) {
  const { user, refresh, logout } = useAuth()
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState(initiallySent ? 'Verification email sent.' : '')
  const [error, setError] = useState('')
  const [cooldown, startCooldown] = useCooldown(60, initiallySent)

  async function resend() {
    setSending(true)
    setError('')
    setNote('')
    try {
      await sendEmailVerification(user, { url: continueUrl() })
      setNote('Verification email sent.')
      startCooldown()
    } catch (err) {
      setError(authMessage(err))
    } finally {
      setSending(false)
    }
  }

  async function check() {
    setBusy(true)
    setError('')
    setNote('')
    try {
      const verified = await refresh()
      if (!verified) setNote('Open the verification link in your email and try again.')
    } catch (err) {
      setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Verify your email" subtitle={`Open the verification link for ${user.email} to activate your account.`}>
      <div className="space-y-4">
        <Alert>{error}</Alert>
        <Alert kind="info">{note}</Alert>
        <Button busy={busy} disabled={sending} onClick={check}>I’ve verified my email</Button>
        <Button variant="secondary" busy={sending} disabled={busy || cooldown > 0} onClick={resend}>
          {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend verification email'}
        </Button>
        <Button variant="secondary" onClick={logout}>Sign out</Button>
      </div>
    </Shell>
  )
}

export function LoadError() {
  const { logout, refresh } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function retry() {
    setBusy(true)
    setError('')
    try {
      await refresh()
    } catch (err) {
      setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Something went wrong" subtitle="We couldn’t load your account.">
      <div className="space-y-4">
        <Alert>{error}</Alert>
        <Button busy={busy} onClick={retry}>Try again</Button>
        <Button variant="secondary" onClick={logout}>Sign out</Button>
      </div>
    </Shell>
  )
}

const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', user: 'Member' }

export function Account() {
  const { user, role, profile, saveName, logout } = useAuth()
  const [name, setName] = useState(profile.displayName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  async function submit(event) {
    event.preventDefault()
    const displayName = name.trim()
    setSaved(false)
    if (!displayName || displayName.length > 60) return setError('Enter a name of 1–60 characters.')
    setError('')
    setBusy(true)
    try {
      await saveName(displayName)
      setName(displayName)
      setSaved(true)
    } catch {
      setError('We couldn’t save your name. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const staff = role === 'owner' || role === 'admin'
  return (
    <Shell title="Your account">
      <form onSubmit={submit} className="mb-4 space-y-4 rounded-2xl border border-black/10 bg-white/60 p-6">
        <Field label="Display name" id="display-name" autoComplete="name" value={name}
          onChange={(event) => { setName(event.target.value); setSaved(false) }} required maxLength={60} />
        <Alert>{error}</Alert>
        {saved && <Alert kind="info">Profile saved.</Alert>}
        <Button type="submit" busy={busy} disabled={name.trim() === profile.displayName}>Save profile</Button>
      </form>
      <dl className="space-y-4 rounded-2xl border border-black/10 bg-white/60 p-6 text-sm">
        <div><dt className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">Email</dt><dd className="mt-1">{user.email}</dd></div>
        <div><dt className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">Role</dt><dd className="mt-1">{ROLE_LABEL[role]}</dd></div>
      </dl>
      <div className="mt-6 space-y-4">
        {staff && <Link href="/admin" className="inline-flex w-full items-center justify-center rounded-full bg-[#252421] px-6 py-3.5 text-sm font-bold text-white transition hover:bg-[#98764e]">Open admin panel</Link>}
        <Button variant="secondary" onClick={logout}>Sign out</Button>
      </div>
    </Shell>
  )
}
