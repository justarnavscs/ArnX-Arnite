import { useState } from 'react'
import { useAuth } from './authContext'
import { ACCOUNT_POLICY_VERSION } from '../config/account-policy'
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
      <p className="mb-4 text-xs font-medium text-[#68645e]">Account policy version {ACCOUNT_POLICY_VERSION}. Your agreement is saved with your account, not in your browser.</p>
      <form noValidate onSubmit={accept} className="space-y-4">
        <Alert>{error}</Alert>
        <section aria-labelledby="required-policies" className="space-y-2">
          <h2 id="required-policies" className="text-base font-semibold">Required for account access</h2>
          <PolicyCheck checked={checked} onChange={setChecked} id="account-policy-check" />
        </section>
        <section aria-labelledby="optional-preferences" className="rounded-xl border border-black/15 bg-white p-4 text-sm leading-6">
          <h2 id="optional-preferences" className="font-semibold">Optional preferences</h2>
          <p className="mt-2">Browser alerts, newsletters, email alerts and optional analytics are separate choices. Continuing here does not enable or change them.</p>
          <p className="mt-2 text-[#68645e]">You can review your notification and email preferences from your account later. You do not need to enable any optional service to continue.</p>
        </section>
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
