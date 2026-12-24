import { useEffect, useState } from 'react'
import Link from '../components/Link'
import { authResult, authUrl, confirmRecoverySession, supabase, verifyEmailCredential } from '../lib/supabase'
import { Alert, Button, Field, Shell } from './ui'
import { authMessage, isAuthRateLimited, isExistingSignup, isMaskedRecoveryRequest, recoveryRequestNotice, recoveryVerificationNotice } from './errors'
import { AuthCaptcha } from './AuthCaptcha'
import { useAuthCaptcha } from './useAuthCaptcha'
import { rememberSignInMethod } from '../lib/sign-in-history.js'

export default function VerifyEmail({ initialEmail = '', purpose = 'signup', onVerified }) {
  const captcha = useAuthCaptcha()
  const [email, setEmail] = useState(initialEmail)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retryAt, setRetryAt] = useState(() => initialEmail ? Date.now() + 60_000 : 0)
  const [now, setNow] = useState(Date.now)
  const cooldown = Math.max(0, Math.ceil((retryAt - now) / 1000))
  const recovery = purpose === 'recovery'

  useEffect(() => {
    if (retryAt <= now) return undefined
    const timer = setTimeout(() => setNow(Date.now()), 1000)
    return () => clearTimeout(timer)
  }, [retryAt, now])

  function startCooldown() {
    const requestedAt = Date.now()
    setNow(requestedAt)
    setRetryAt(requestedAt + 60_000)
  }

  async function verify(event) {
    event.preventDefault()
    setBusy('verify')
    setError('')
    setNotice('')
    try {
      const data = await verifyEmailCredential(email.trim(), value.trim(), purpose)
      if (!recovery) rememberSignInMethod('email', data?.session)
      if (data?.session) {
        const id = recovery ? await confirmRecoverySession(data) : data.session.user?.id
        if (id) onVerified?.(id)
      }
    } catch (error) {
      if (error.code === 'invalid_confirmation_input') {
        setError('Enter the email and code, or paste the original confirmation link.')
      } else if (isAuthRateLimited(error)) {
        setError(authMessage(error))
      } else {
        setError(recovery
          ? recoveryVerificationNotice
          : 'This code or link couldn’t be verified. If you already opened it, try signing in. Otherwise, request a fresh email.')
      }
    } finally {
      setBusy('')
    }
  }

  async function resend() {
    if (busy || cooldown) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter the email address you signed up with.')
      return
    }
    setBusy('resend')
    setError('')
    setNotice('')
    try {
      const response = await captcha.protectedRequest((options) => recovery
        ? supabase.auth.resetPasswordForEmail(email.trim(), { ...options, redirectTo: authUrl('/reset') })
        : supabase.auth.resend({
          type: 'signup', email: email.trim(), options: { ...options, emailRedirectTo: authUrl('/signin') },
        }))
      authResult(response)
      startCooldown()
      setNotice(recovery ? recoveryRequestNotice
        : 'If this account needs confirmation, a new email is on its way.')
    } catch (error) {
      if (recovery && isMaskedRecoveryRequest(error)) {
        startCooldown()
        setNotice(recoveryRequestNotice)
      } else if (!recovery && (isExistingSignup(error) || error?.code === 'user_not_found')) {
        startCooldown()
        setNotice('If this account needs confirmation, a new email is on its way.')
      } else {
        if (isAuthRateLimited(error)) startCooldown()
        setError(authMessage(error))
      }
    } finally {
      setBusy('')
    }
  }

  return (
    <Shell title={recovery ? "Verify password reset" : "Verify your email"} subtitle="Enter the code from your email, or paste the original link from the email here.">
      {!recovery && <section aria-label="Existing account options" className="mb-5 rounded-2xl border border-[#b89b72]/50 bg-white/70 p-4">
        <h2 className="text-lg font-bold">Already have an account?</h2>
        <p className="mt-2 text-sm leading-6">Already verified your email? You won’t receive another signup code. Continue to log in or reset your password instead.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <Link href="/signin" className="flex min-h-11 items-center justify-center rounded-full bg-[#252421] px-3 py-2 text-center text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:active:scale-[.98]">Log in</Link>
          <Link href="/forgot" className="flex min-h-11 items-center justify-center rounded-full border border-black/20 px-3 py-2 text-center text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:active:scale-[.98]">Reset your password</Link>
        </div>
      </section>}
      <form className="space-y-4" onSubmit={verify} noValidate>
        {initialEmail && !notice && <Alert kind="info">If this address is new or still unverified: Check your inbox and spam folder for the verification email from Arnite Accounts.</Alert>}
        <Alert>{error}</Alert>
        <Alert kind="info">{notice}</Alert>
        <Field id="verify-email" label="Email address" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="verification" label="Verification code or link" autoComplete="one-time-code"
          spellCheck={false} autoCapitalize="none" maxLength={4096} required value={value} onChange={(e) => setValue(e.target.value)} />
        <Button type="submit" busy={busy === 'verify'} disabled={Boolean(busy) || !value.trim()}>{recovery ? 'Verify reset' : 'Verify email'}</Button>
        <AuthCaptcha enabled={captcha.enabled} status={captcha.status} containerRef={captcha.container} onReset={captcha.reset} busy={Boolean(busy)} />
        <Button variant="secondary" busy={busy === 'resend'} disabled={Boolean(busy) || cooldown > 0 || !captcha.ready} onClick={resend}>
          {cooldown ? `Resend in ${cooldown}s` : recovery ? 'Resend reset email' : 'Resend verification email'}
        </Button>
      </form>
      {recovery && <p className="mt-6 text-sm"><Link href="/signin" className="font-semibold underline">Back to log in</Link></p>}
    </Shell>
  )
}
