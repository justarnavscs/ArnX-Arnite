import { useEffect, useState } from 'react'
import Link from '../components/Link'
import { authResult, authUrl, confirmRecoverySession, exchangeCallback, supabase } from '../lib/supabase'
import { navigate } from '../lib/route'
import { useAuth } from './authContext'
import { roleName, roleSummary, isCoowner, isManagingDirector } from './roles'
import { authMessage, authenticatedRestrictionNotice, isExistingSignup, isMaskedRecoveryRequest, recoveryRequestNotice, signInMessage } from './errors'
import { readLastSignInMethod, rememberSignInMethod, SIGN_IN_METHOD_LABELS } from '../lib/sign-in-history.js'
import { Alert, Button, Field, Shell } from './ui'
import { AddPasskey, SignInMethods } from './AuthMethods'
import PasswordHelp from './PasswordHelp'
import PasswordField from './PasswordField'
import OwnerAuthenticator, { RecoveryAuthenticator } from './OwnerAuthenticator'
import AdminHoldButton from './AdminHoldButton'
import { StaffIdleSettings } from './StaffIdleSession'
import { isIdleStaffRole } from './staff-idle.js'
import { PolicyCheck, PolicyLinks } from './PolicyLinks'
import VerifyEmail from './VerifyEmail'
import { AuthCaptcha } from './AuthCaptcha'
import { useAuthCaptcha } from './useAuthCaptcha'
import { passwordProblem } from './passwords'
import AccountCardPreview from './AccountCardPreview'
import AccountAvatar from './AccountAvatar'
import DirectoryReadinessProof from './DirectoryReadinessProof'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
function AccountModes({ registration = false }) {
  const [lastUsed] = useState(readLastSignInMethod)
  const options = [
    { path: '/signin', label: 'Log in', current: !registration },
    { path: '/signup', label: 'Create account', current: registration },
  ]
  return (
    <div className="mb-6 space-y-3">
      <nav aria-label="Account options" className="grid grid-cols-2 gap-1 rounded-2xl border border-black/10 bg-white/60 p-1">
        {options.map(({ path, label, current }) => (
          <Link key={path} href={path} aria-current={current ? 'page' : undefined}
            className={`flex min-h-11 items-center justify-center rounded-xl px-2 py-2 text-center text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#806342] ${current ? 'bg-[#252421] text-white' : 'text-[#4a433a] hover:bg-black/5'}`}>
            {label}
          </Link>
        ))}
      </nav>
      {lastUsed && <p className="text-sm text-[#68645e]">Last used on this browser: <strong>{SIGN_IN_METHOD_LABELS[lastUsed]}</strong></p>}
    </div>
  )
}

export function SignIn({ idleExpired = false }) {
  const captcha = useAuthCaptcha()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { callbackFailed } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (!EMAIL_RE.test(email.trim())) return setError('Enter a valid email address.')
    if (!password) return setError('Enter your password.')
    setError('')
    setBusy(true)
    try {
      const data = authResult(await captcha.protectedRequest((options) => supabase.auth.signInWithPassword({ email: email.trim(), password, options })))
      rememberSignInMethod('email', data?.session)
    } catch (err) {
      setError(signInMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Log in" subtitle="Welcome back to Arnite.">
      <AccountModes />
      {idleExpired && <div className="mb-4"><Alert kind="info">This browser signed out after 15 minutes without activity. Log in again to return to the workspace.</Alert></div>}
      <p className="mb-5 text-sm leading-6">We use your sign-in details to verify identity, keep you signed in and protect your account. Read the <PolicyLinks separate /> notices before continuing.</p>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Alert>{error || (callbackFailed && 'This link couldn’t be opened. Verify your email below or try signing in.')}</Alert>
        <Field label="Email" id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <PasswordField label="Password" id="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <AuthCaptcha enabled={captcha.enabled} status={captcha.status} containerRef={captcha.container} onReset={captcha.reset} busy={busy} />
          <Button type="submit" busy={busy} disabled={!captcha.ready}>Log in</Button>
      </form>
      <p className="mt-4 text-sm"><Link href="/verify" className="font-semibold text-[#806342] underline">Verify your email</Link></p>
      <SignInMethods />
      <p className="mt-4 text-sm"><Link href="/forgot" className="font-semibold text-[#806342] underline">Forgot your password?</Link></p>
    </Shell>
  )
}

function validateSignUp({ name, email, password, confirm }) {
  if (name.trim().length < 2 || name.trim().length > 60) return 'Enter your name (2–60 characters).'
  if (!EMAIL_RE.test(email.trim())) return 'Enter a valid email address.'
  const problem = passwordProblem(password)
  if (problem) return problem
  if (password !== confirm) return 'Passwords don’t match.'
  return ''
}

export function SignUp() {
  const captcha = useAuthCaptcha()
  const [sent, setSent] = useState(false)
  const [checked, setChecked] = useState(false)
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    if (!checked) return setError('Review and accept the account policies before creating an account.')
    const problem = validateSignUp(form)
    if (problem) return setError(problem)
    setError('')
    setBusy(true)
    try {
      const data = authResult(await captcha.protectedRequest((options) => supabase.auth.signUp({
        email: form.email.trim(),
        password: form.password,
        options: { ...options, data: { display_name: form.name.trim() }, emailRedirectTo: authUrl('/signin') },
      })))
      rememberSignInMethod('email', data?.session)
      setSent(true)
    } catch (err) {
      // Match normal signup: an unauthenticated visitor must not learn whether an email is registered.
      if (isExistingSignup(err)) setSent(true)
      else setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (sent) return <VerifyEmail initialEmail={form.email.trim()} />

  return (
    <Shell title="Create account" subtitle="New to Arnite? Register with email or an available provider.">
      <AccountModes registration />
      <p className="mb-5 text-sm leading-6">Already have an Arnite account? Choose Log in above or <Link href="/forgot" className="font-semibold text-[#806342] underline">reset your password</Link>. Creating another account won’t resend a code to a verified address.</p>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Alert>{error}</Alert>
        <Field label="Name" id="name" autoComplete="name" maxLength={60} required value={form.name} onChange={set('name')} />
        <Field label="Email" id="email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} />
        <PasswordField label="Password (12+ characters)" id="password" autoComplete="new-password" minLength={12} maxLength={72} required value={form.password} onChange={set('password')} />
        <PasswordField label="Confirm password" id="confirm" visibilityLabel="Show confirmation password" autoComplete="new-password" required value={form.confirm} onChange={set('confirm')} />
        <PasswordHelp password={form.password} onSuggest={(password) => setForm((current) => ({ ...current, password, confirm: password }))} />
        <PolicyCheck checked={checked} onChange={setChecked} id="signup-policy-check" />
        <p className="text-sm text-[#68645e]">After verifying your email, you’ll confirm your agreement to record it on your account.</p>
        <AuthCaptcha enabled={captcha.enabled} status={captcha.status} containerRef={captcha.container} onReset={captcha.reset} busy={busy} />
          <Button type="submit" busy={busy} disabled={!checked || !captcha.ready}>Create account</Button>
      </form>
      <p className="mt-6 text-sm">To use a provider, review and accept the policies above. You can leave the email and password fields empty.</p>
      <SignInMethods registration consent={checked && !busy} />
    </Shell>
  )
}

export function Forgot({ initialEmail = '', fromAccount = false } = {}) {
  const captcha = useAuthCaptcha()
  const [email, setEmail] = useState(initialEmail)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (!EMAIL_RE.test(email.trim())) return setError('Enter a valid email address.')
    setError('')
    setBusy(true)
    try {
      authResult(await captcha.protectedRequest((options) => supabase.auth.resetPasswordForEmail(email.trim(), { ...options, redirectTo: authUrl('/reset') })))
      setSent(true)
    } catch (err) {
      if (isMaskedRecoveryRequest(err)) setSent(true)
      else setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Reset password" subtitle="Request a recovery link for an eligible account.">
      {sent ? (
        <div className="space-y-4">
          <Alert kind="info">{recoveryRequestNotice}</Alert>
          <Link href="/reset" className="font-semibold underline">Enter your reset code or link</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-5" noValidate>
          <Alert>{error}</Alert>
          <Field label="Email" id="email" type="email" autoComplete="email" required readOnly={fromAccount} value={email} onChange={(e) => setEmail(e.target.value)} />
          <p className="text-sm text-[#68645e]">Changing a password does not remove any account restriction.</p>
          <AuthCaptcha enabled={captcha.enabled} status={captcha.status} containerRef={captcha.container} onReset={captcha.reset} busy={busy} />
          <Button type="submit" busy={busy} disabled={!captcha.ready}>Send reset link</Button>
        </form>
      )}
      <p className="mt-8 text-sm"><Link href={fromAccount ? "/account" : "/signin"} className="font-semibold text-[#806342] underline">{fromAccount ? "Back to your account" : "Back to log in"}</Link></p>
    </Shell>
  )
}

export function ResetPassword() {
  const [status, setStatus] = useState('loading')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [recoveryId, setRecoveryId] = useState(null)
  const [stepUp, setStepUp] = useState(false)
  const [verifiedNotice, setVerifiedNotice] = useState(false)

  useEffect(() => {
    let active = true
    exchangeCallback().then(async (data) => {
      if (data?.redirectType !== 'recovery' || !data.session) return null
      return confirmRecoverySession(data)
    }).then(
      (id) => { if (active) { setRecoveryId(id || null); setStatus(id ? 'ready' : 'invalid') } },
      () => { if (active) setStatus('invalid') },
    )
    return () => { active = false }
  }, [])

  async function submit(event) {
    event.preventDefault()
    if (!recoveryId || stepUp || busy) return
    setError('')
    setVerifiedNotice(false)
    const problem = passwordProblem(password)
    if (problem) return setError(problem)
    if (password !== confirm) return setError('Passwords don’t match.')
    setBusy(true)
    try {
      const current = authResult(await supabase.auth.getSession())?.session
      if (current?.user?.id !== recoveryId) {
        setPassword(''); setConfirm(''); setRecoveryId(null); setStatus('invalid')
        return
      }
      // The recovery session must still belong to the same provider-verified
      // account at the moment of the actual password update.
      await confirmRecoverySession({ session: current })
      authResult(await supabase.auth.updateUser({ password }))
      navigate('/account', { replace: true })
    } catch (err) {
      if (err?.code === 'user_banned') {
        setPassword(''); setConfirm(''); setRecoveryId(null); setStepUp(false); setStatus('restricted')
        setError(authenticatedRestrictionNotice)
      } else if (err?.code === 'insufficient_aal') {
        setStepUp(true)
        setError('')
      } else setError(authMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (status === 'restricted') return <Shell title="Account access restricted"><Alert>{authenticatedRestrictionNotice}</Alert><Link href="/signin" className="underline">Back to log in</Link></Shell>
  if (status === 'invalid') return <VerifyEmail purpose="recovery" onVerified={id => { setRecoveryId(id || null); setStatus(id ? 'ready' : 'invalid') }} />

  return (
    <Shell title="Choose a new password">
      {status === 'loading' && <p>Checking your reset link…</p>}
      {status === 'ready' && stepUp && <div className="space-y-4">
        <h2 className="text-xl font-bold">Verify your authenticator to continue</h2>
        <RecoveryAuthenticator key={recoveryId} userId={recoveryId} onVerified={() => { setStepUp(false); setVerifiedNotice(true) }} />
        <Link href="/signin" className="underline">Cancel recovery and log in</Link>
      </div>}
      {status === 'ready' && !stepUp && (
        <form onSubmit={submit} className="space-y-5">
          <Alert>{error}</Alert>
          {verifiedNotice && <Alert kind="info">Authenticator verified. Review your new password and select Update password to finish.</Alert>}
          <PasswordField label="New password" id="password" visibilityLabel="Show new password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <PasswordField label="Confirm password" id="confirm" visibilityLabel="Show confirmation password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <PasswordHelp password={password} onSuggest={(value) => { setPassword(value); setConfirm(value) }} />
          <Button type="submit" busy={busy}>Update password</Button>
        </form>
      )}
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

const accountGroups = [
  ['Sign-in and security', [
    ['/active-devices', 'Active devices', 'Review and sign out other Arnite browser sessions.'],
    ['/account-activity', 'Security activity', 'Review the security events recorded for your account.'],
    ['/forgot', 'Reset password', 'Request a recovery link to your existing account email.'],
  ]],
  ['Notifications and email', [
    ['/browser-notifications', 'Browser notifications', 'Choose whether this browser receives alerts.'],
    ['/notifications', 'Email preferences', 'Manage newsletter and new-post alert preferences.'],
  ]],
  ['Privacy and terms', [
    ['/privacy', 'Privacy & data collection', 'See what we collect and how to make a privacy request.'],
    ['/terms', 'Terms of use', 'Review the terms for your account.'],
  ]],
  ['On this device', [
    ['/settings', 'Appearance and site settings', 'Customize motion, theme and other browser preferences.'],
    ['/install', 'Install Arnite', 'Find the install options available to this device.'],
  ]],
]

function AccountSettings() {
  return (
    <div aria-label="Account settings" className="mt-6 grid gap-4 sm:grid-cols-2">
      {accountGroups.map(([heading, links]) => (
        <section key={heading} aria-label={heading} className="min-w-0 rounded-2xl border border-black/10 bg-white/65 p-4 sm:p-5">
          <h2 className="font-bold">{heading}</h2>
          <ul className="mt-1 divide-y divide-black/10">
            {links.map(([href, label, description]) => {
              const id = 'account-setting-' + href.slice(1)
              return <li key={href}>
                <Link href={href} aria-labelledby={id} aria-describedby={id + '-detail'} className="block min-h-11 rounded py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:active:scale-[.98]">
                  <span id={id} className="font-semibold text-[#806342] underline underline-offset-2">{label}</span>
                  <span id={id + '-detail'} className="mt-1 block text-[#68645e]">{description}</span>
                </Link>
              </li>
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function Account() {
  const { user, role, profile, saveName, logout } = useAuth()
  const [name, setName] = useState(profile.displayName || '')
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
    } catch (error) {
      setError(error?.code === 'PT429' ? 'Too many profile changes. Wait a minute and try again.' : 'We couldn’t save your name. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const staff = role === 'owner' || role === 'admin' || isCoowner(role)
  const adminEnrollment = role === 'admin' && import.meta.env.VITE_ARNITE_ADMIN_MFA_ENABLED === 'true' && import.meta.env.VITE_ARNITE_MEMBER_MFA_ENABLED !== 'true'
  return (
    <Shell title="Your account" subtitle="Manage your profile, security and preferences." wide>
      <AccountAvatar key={user.id} userId={user.id} name={profile.displayName} role={role} />
      <form onSubmit={submit} className="mb-4 space-y-4 rounded-2xl border border-black/10 bg-white/60 p-6">
        <AccountCardPreview name={name} draft={name !== (profile.displayName || '')} />
        <Field label="Display name" id="display-name" autoComplete="name" value={name} disabled={busy}
          onChange={(event) => { setName(event.target.value); setSaved(false) }} required maxLength={60} />
        <Alert>{error}</Alert>
        {saved && <Alert kind="info">Profile saved.</Alert>}
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="submit" busy={busy} disabled={name.trim() === profile.displayName}>Save profile</Button>
          <Button variant="secondary" type="button" disabled={busy || name === (profile.displayName || '')} onClick={() => {
            setName(profile.displayName || ''); setSaved(false); setError('')
          }}>Discard name edit</Button>
        </div>
      </form>
      <dl className="space-y-4 rounded-2xl border border-black/10 bg-white/60 p-6 text-sm">
        <div><dt className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">Email</dt><dd className="mt-1">{user.email}</dd></div>
        <div><dt className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">Role</dt>
          <dd className="mt-1">{roleName(role)}<span className="mt-1 block text-[#68645e]">{roleSummary(role)}</span></dd>
        </div>
      </dl>
      <AccountSettings />
      <div className="mt-6 space-y-4">
        {staff && <AdminHoldButton />}
        {role==='owner' && import.meta.env.VITE_ARNITE_STAFF_DIRECTORY_READINESS_PROOF_UI === 'true' && <DirectoryReadinessProof key={user.id} />}
        {isManagingDirector(role) && <section aria-label="Managing Director workspace" className="space-y-3 rounded-2xl border border-black/10 bg-white/65 p-4">
          <h2 className="font-bold">Managing Director workspace</h2>
          <p className="text-sm">Verify your authenticator before using editorial tools.</p>
          {import.meta.env.VITE_ARNITE_STAFF_DIRECTORY_ENABLED === 'true' && <Link href="/admin" className="block min-h-11 text-sm font-semibold underline">Admin panel · user directory</Link>}
          {import.meta.env.VITE_ARNITE_STAFF_DIRECTORY_ENABLED !== 'true' && import.meta.env.VITE_ARNITE_STAFF_MODERATION_ENABLED === 'true' && <Link href="/admin" className="block min-h-11 text-sm font-semibold underline">Ordinary account moderation</Link>}
          <Link href="/editor" className="block min-h-11 text-sm font-semibold underline">Blog editor</Link>
          <Link href="/blog" className="block min-h-11 text-sm font-semibold underline">Find comments to moderate</Link>
          <Link href="/site-editor" className="block min-h-11 text-sm font-semibold underline">Visual site editor</Link>
        </section>}
        {role === 'writer' && <Link href="/editor" className="block text-sm font-semibold underline">Open my drafts</Link>}
        {role === 'moderator' && <Link href="/blog" className="block text-sm font-semibold underline">Find comments to moderate</Link>}
        <AddPasskey />
        {isIdleStaffRole(role) && <StaffIdleSettings />}
        <OwnerAuthenticator key={user.id} userId={user.id} requireBackupAcknowledgment={adminEnrollment} allowEnrollment={role === 'owner' || adminEnrollment || import.meta.env.VITE_ARNITE_MEMBER_MFA_ENABLED === 'true'} />
        <Button variant="secondary" onClick={logout}>Sign out</Button>
      </div>
    </Shell>
  )
}
