import { useState } from 'react'
import { useAuth } from './authContext'
import { PolicyCheck } from './PolicyLinks'
import { Alert, Button, Shell } from './ui'

export default function AccountAgreement() {
  const { acknowledgePolicy, logout } = useAuth()
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function accept(event) {
    event.preventDefault()
    if (!checked || busy) return
    setError('')
    setBusy(true)
    try {
      await acknowledgePolicy()
    } catch {
      setError('Couldn’t record your agreement. Please try again or sign in again if your session ended.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Review the account policies" subtitle="To use your account, agree to the terms and acknowledge the privacy notice. You can still read the site and blog without an account.">
      <form noValidate onSubmit={accept} className="space-y-4">
        <Alert>{error}</Alert>
        <PolicyCheck checked={checked} onChange={setChecked} id="account-policy-check" />
        <Button type="submit" busy={busy} disabled={!checked}>Agree and continue</Button>
      </form>
      <div className="mt-4 flex flex-wrap gap-4 text-sm">
        <button type="button" className="font-semibold underline" disabled={busy} onClick={async () => {
          try { await logout() } catch { setError('Couldn’t sign out. Please try again.') }
        }}>Sign out</button>
        <a className="font-semibold underline" href="/blog">Read the public blog</a>
      </div>
    </Shell>
  )
}
