import { useState } from 'react'
import Link from '../components/Link'
import { authResult, authUrl, confirmEmail, supabase } from '../lib/supabase'
import { Alert, Button, Field, Shell } from './ui'

export default function VerifyEmail({ initialEmail = '' }) {
  const [email, setEmail] = useState(initialEmail)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function verify(event) {
    event.preventDefault()
    setBusy('verify')
    setError('')
    setNotice('')
    try {
      await confirmEmail(email.trim(), value.trim())
    } catch (error) {
      setError(error.code === 'invalid_confirmation_input'
        ? 'Enter the email and code, or paste the original confirmation link.'
        : 'This code or link couldn’t be verified. Try signing in if you already opened the link, or request a fresh email.')
    } finally {
      setBusy('')
    }
  }

  async function resend() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter the email address you signed up with.')
      return
    }
    setBusy('resend')
    setError('')
    setNotice('')
    try {
      authResult(await supabase.auth.resend({
        type: 'signup', email: email.trim(), options: { emailRedirectTo: authUrl('/signin') },
      }))
      setNotice('If this account needs confirmation, a new email is on its way.')
    } catch (error) {
      setError(error.status === 429 ? 'Please wait before requesting another email.' : 'Couldn’t send a new confirmation email. Try again later.')
    } finally {
      setBusy('')
    }
  }

  return (
    <Shell title="Verify your email" subtitle="Enter the code from your email, or copy the original confirmation link from the email and paste it here.">
      <form className="space-y-4" onSubmit={verify} noValidate>
        {initialEmail && !notice && <Alert kind="info">Check your inbox and spam folder for the verification email.</Alert>}
        <Alert>{error}</Alert>
        <Alert kind="info">{notice}</Alert>
        <Field id="verify-email" label="Email address" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="verification" label="Verification code or link" autoComplete="one-time-code"
          spellCheck={false} autoCapitalize="none" maxLength={4096} required value={value} onChange={(e) => setValue(e.target.value)} />
        <Button type="submit" busy={busy === 'verify'} disabled={Boolean(busy) || !value.trim()}>Verify email</Button>
        <Button variant="secondary" busy={busy === 'resend'} disabled={Boolean(busy)} onClick={resend}>Resend verification email</Button>
      </form>
      <p className="mt-6 text-sm"><Link href="/signin" className="font-semibold underline">Back to sign in</Link></p>
    </Shell>
  )
}
