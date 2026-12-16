import { useEffect, useState } from 'react'
import { Alert } from '../auth/ui'
import { authResult, supabase } from '../lib/supabase'

const CHANNEL = { browser: 'Browser notification', newsletter: 'Newsletter', post_alerts: 'New-post email alert' }
const STATE = {
  approved: 'Approved, no delivery attempt recorded',
  in_progress: 'Delivery in progress',
  ended_pending: 'Ended with pending deliveries',
  recorded: 'Outcomes recorded',
  unconfirmed: 'Started, outcomes unconfirmed',
}
const COUNTS = {
  attempted: 'Attempted', accepted: 'Accepted by provider', failed: 'Failed',
  skipped: 'Skipped', pending: 'Pending', expired: 'Expired endpoints', cleanup_failed: 'Cleanup failures',
}
const healthLabels = {
  checking: 'Checking…', configured: 'Configured', disabled: 'Not configured', unknown: 'Status unavailable',
}

function cleanEntry(input) {
  if (!input || !Object.hasOwn(CHANNEL, input.channel) || !Object.hasOwn(STATE, input.state) ||
    typeof input.at !== 'string' || input.at.length > 40) return null
  const date = new Date(input.at)
  if (!Number.isFinite(date.getTime())) return null
  const counts = Object.keys(COUNTS).flatMap(key =>
    Number.isSafeInteger(input[key]) && input[key] >= 0 ? [{ label: COUNTS[key], value: input[key] }] : [])
  return { channel: CHANNEL[input.channel], state: STATE[input.state], at: date.toISOString(), counts }
}

async function readHealth(url, property, signal) {
  try {
    const response = await fetch(url, { cache: 'no-store', signal })
    if (!response.ok) return 'unknown'
    const body = await response.json()
    return typeof body?.[property] !== 'boolean' ? 'unknown' : body[property] ? 'configured' : 'disabled'
  } catch { return 'unknown' }
}

export default function NotificationActivity() {
  const [log, setLog] = useState({ status: 'loading', entries: [] })
  const [health, setHealth] = useState({ browser: 'checking', email: 'checking' })
  useEffect(() => {
    let alive = true
    const controller = new AbortController()
    const { signal } = controller
    const timeout = setTimeout(() => controller.abort(), 6500)
    const browse = readHealth('/api/push?view=health', 'enabled', signal)
    const email = readHealth('/api/newsletter', 'available', signal)
    Promise.all([browse, email]).then(([browser, email]) => { if (alive) setHealth({ browser, email }) })
    supabase.rpc('arnite_owner_notification_activity').abortSignal(signal).then(result => {
      const values = authResult(result)
      if (!Array.isArray(values)) throw new Error('Unexpected activity result')
      const entries = values.slice(0, 25).map(cleanEntry).filter(Boolean)
      if (values.length && entries.length !== values.length) throw new Error('Unexpected activity records')
      if (alive) setLog({ status: 'ready', entries })
    }).catch(() => { if (alive) setLog({ status: 'error', entries: [] }) })
    return () => { alive = false; clearTimeout(timeout); controller.abort() }
  }, [])

  return (
    <section aria-labelledby="notification-operations" className="mt-8 space-y-4">
      <h2 id="notification-operations" className="text-xl font-black">Notification operations</h2>
      <p className="text-sm text-[#68645e]">Owner only. Configuration status is not a delivery test.</p>
      <dl className="grid gap-3 sm:grid-cols-2">
        {[['Browser push', health.browser], ['Email updates', health.email]].map(([label, state]) => (
          <div key={label} className="min-w-0 rounded-2xl border border-black/10 bg-white/70 p-4">
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="mt-1 text-sm font-bold text-[#806342]" role="status">{healthLabels[state]}</dd>
          </div>
        ))}
      </dl>
      <div className="rounded-2xl border border-black/10 bg-white/70 p-4">
        <h3 className="font-bold">Recent broadcast activity</h3>
        <p className="mt-1 text-sm text-[#68645e]">Up to 25 broadcasts in the last 30 days. Provider acceptance does not mean a reader saw the message. Earlier browser sends are not reconstructed.</p>
        {log.status === 'loading' && <p role="status" className="mt-3 text-sm">Loading notification activity…</p>}
        {log.status === 'error' && <Alert>Couldn’t load activity securely. Use Refresh to try again.</Alert>}
        {log.status === 'ready' && log.entries.length === 0 && <p className="mt-3 text-sm">No broadcast activity has been recorded in this period.</p>}
        {log.entries.length > 0 && (
          <ol className="mt-3 divide-y divide-black/10">
            {log.entries.map((entry, index) => (
              <li key={entry.at + ':' + index} className="space-y-2 py-3">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-semibold">{entry.channel}</span>
                  <time dateTime={entry.at} className="text-sm text-[#68645e]">{new Date(entry.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</time>
                </div>
                <p className="text-sm">{entry.state}</p>
                {entry.counts.length > 0 && <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {entry.counts.map(({ label, value }) => <div key={label} className="flex gap-1"><dt>{label}:</dt><dd className="font-semibold">{value}</dd></div>)}
                </dl>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
