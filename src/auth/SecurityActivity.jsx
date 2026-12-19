import { useEffect, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { Alert, Shell } from './ui'

const EVENT = Object.freeze({
  login: 'Sign-in attempt recorded',
  logout: 'Sign-out recorded',
  user_signedup: 'Account signup recorded',
  user_recovery_requested: 'Password recovery requested',
  user_updated_password: 'Password changed',
  identity_linked: 'Sign-in method linked',
  identity_unlinked: 'Sign-in method unlinked',
  factor_in_progress: 'Authenticator setup started',
  factor_unenrolled: 'Authenticator removed',
  verification_attempted: 'Authenticator verification attempted',
  passkey_created: 'Passkey added',
  passkey_deleted: 'Passkey removed',
})

const UTC = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
})

function safeEvents(data, siteWide) {
  if (!Array.isArray(data) || data.length > 50) throw new Error('Unexpected audit response')
  return data.map((raw) => {
    if (!raw || typeof raw.at !== 'string' || Number.isNaN(Date.parse(raw.at)) || !Object.hasOwn(EVENT, raw.kind) ||
      (siteWide && (typeof raw.account_ref !== 'string' || !/^[0-9a-f]{12}$/.test(raw.account_ref)))) {
      throw new Error('Unexpected audit event')
    }
    return { at: raw.at, title: EVENT[raw.kind], accountRef: siteWide ? raw.account_ref : null }
  })
}

export function SecurityActivityList({ userId, siteWide = false }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  const current = result?.attempt === attempt ? result : null
  const title = siteWide ? 'Site-wide account activity' : 'Recent activity'
  const sectionId = siteWide ? 'site-wide-account-activity' : 'personal-account-activity'

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const rows = safeEvents(authResult(await supabase.rpc('arnite_security_activity', {
          p_expected_user_id: userId, p_site_wide: siteWide,
        }).abortSignal(controller.signal)), siteWide)
        if (!controller.signal.aborted) setResult({ attempt, rows })
      } catch {
        if (!controller.signal.aborted) setResult({ attempt, error: true })
      }
    })()
    return () => controller.abort()
  }, [attempt, siteWide, userId])

  return (
    <section aria-labelledby={sectionId} aria-busy={!current}
      className="mb-6 space-y-3 rounded-2xl border border-black/10 bg-white/60 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={sectionId} className="text-lg font-black">{title}</h2>
        <button type="button" disabled={!current} onClick={() => setAttempt(value => value + 1)}
          aria-label={siteWide ? 'Refresh site-wide account activity' : 'Refresh account activity'}
          className="min-h-11 rounded-full border border-black/15 px-4 text-sm font-semibold disabled:opacity-60">
          Refresh
        </button>
      </div>
      <p className="text-sm leading-6 text-[#68645e]">
        {siteWide ? 'Owner only. Account references let you match events without exposing email, IP addresses or raw logs. ' : ''}
        Up to 50 recorded events from the last 30 days. Sign-in attempts do not confirm a successful login.
      </p>
      {!current ? <p role="status" className="text-sm">Loading recorded activity…</p>
        : current.error ? <Alert>Couldn’t load account activity securely. Try refreshing after signing in again.</Alert>
        : current.rows.length === 0 ? <p className="text-sm">No recorded events in this period. This does not mean there was no activity.</p>
        : <ol className="divide-y divide-black/10">
          {current.rows.map(({ at, title: eventTitle, accountRef }, index) => (
            <li key={at + ':' + index} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 text-sm">
              <div><p className="font-semibold">{eventTitle}</p>
                {accountRef && <p className="mt-1 break-all">Account ref: <code>{accountRef}</code></p>}</div>
              <time dateTime={at} className="text-[#68645e]">{UTC.format(new Date(at))} UTC</time>
            </li>
          ))}
        </ol>}
    </section>
  )
}

export default function AccountActivity({ userId }) {
  return (
    <Shell title="Security activity" subtitle="Review recorded sign-in and account security events for your own account.">
      <SecurityActivityList userId={userId} />
      <Link href="/account" className="text-sm font-semibold underline">Back to your account</Link>
    </Shell>
  )
}
