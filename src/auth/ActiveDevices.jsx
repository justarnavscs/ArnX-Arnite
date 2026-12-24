import { useEffect, useRef, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { Alert, Button, Shell } from './ui'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function signedInTime(value) {
  const time = value ? new Date(value) : null
  return time && Number.isFinite(time.getTime()) ? dateFormat.format(time) : null
}

export default function ActiveDevices({ userId }) {
  const [state, setState] = useState({ loading: true, rows: [] })
  const [attempt, setAttempt] = useState(0)
  const pending = useRef(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const current = state.rows.find((entry) => entry.current_device)
  const others = state.rows.filter((entry) => !entry.current_device)
  const listed = [current, ...others.slice(0, 49)].filter(Boolean)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const rows = authResult(await supabase.rpc('arnite_list_device_sessions', { expected_user_id: userId })
          .abortSignal(controller.signal))
        if (!Array.isArray(rows) || rows.filter((row) => row?.current_device === true).length !== 1 ||
          rows.some((row) => !sessionIdPattern.test(row?.session_id))) throw new Error('Unexpected session list')
        if (!controller.signal.aborted) setState({ loading: false, rows })
      } catch {
        if (!controller.signal.aborted) setState({ loading: false, rows: [], unavailable: true })
      }
    }
    void load()
    return () => controller.abort()
  }, [attempt, userId])

  function reload() {
    setError('')
    setState((previous) => ({ ...previous, loading: true }))
    setAttempt((value) => value + 1)
  }

  async function endSession(other) {
    if (pending.current || busy || state.loading || !current || other?.current_device) return
    const all = !other
    const description = all ? 'Sign out all other Arnite sessions?' : 'Sign out this Arnite session?'
    if (!window.confirm(description + ' This browser will stay signed in.')) return
    pending.current = true
    setBusy(all ? 'all' : other.session_id)
    setError('')
    setNote('')
    try {
      const args = { expected_user_id: userId, expected_session_id: current.session_id }
      const response = all
        ? await supabase.rpc('arnite_end_other_device_sessions', args)
        : await supabase.rpc('arnite_end_device_session', { ...args, target_session_id: other.session_id })
      const count = authResult(response)
      if (!Number.isInteger(count) || count < 0 || (!all && count > 1)) throw new Error('Unexpected sign-out result')
      setNote(count === 0 ? 'No matching session was left to sign out.' : count === 1 ? 'Ended renewal for one other session.' : `Ended renewal for ${count} other sessions.`)
      reload()
    } catch (err) {
      setError(err?.code === 'PT429' ? 'Too many session changes. Wait a minute and try again.' : 'Couldn’t confirm the sign-out. Refresh the list before trying again.')
    } finally {
      pending.current = false
      setBusy('')
    }
  }

  return (
    <Shell title="Active devices" subtitle="Review the browsers signed into your Arnite account. A session is not a live online status or a device location.">
      <div className="space-y-4">
        <Link className="inline-flex min-h-11 items-center font-semibold underline" href="/account">Back to your account</Link>
        <Alert>{error}</Alert>
        <Alert kind="info">{note}</Alert>
        {state.unavailable && !state.loading && <Alert>Device sessions aren’t available right now. Email sign-in and password reset are still available.</Alert>}
        {state.loading ? <p role="status" className="text-sm">Checking signed-in browsers…</p> : <>
          {listed.length > 0 && <ul aria-label="Signed-in browsers" className="space-y-3">
            {listed.map((entry) => {
              const start = signedInTime(entry.signed_in_at)
              return <li key={entry.session_id} className="rounded-2xl border border-black/15 bg-white/65 p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="break-words font-bold">{entry.browser || 'Unknown browser'} · {entry.platform || 'Unknown platform'}</p>
                  {start && <p className="mt-1 text-sm text-[#68645e]">Signed in <time dateTime={entry.signed_in_at}>{start}</time></p>}
                  {entry.current_device && <p className="mt-1 text-sm font-semibold">This device</p>}
                </div>
                {!entry.current_device && <button type="button" className="mt-2 min-h-11 rounded-xl border border-black/25 px-3 text-sm font-semibold underline disabled:opacity-50 sm:mt-0"
                  disabled={Boolean(busy)} onClick={() => void endSession(entry)}>
                  {busy === entry.session_id ? 'Signing out…' : 'Sign out this device'}
                </button>}
              </li>
            })}
          </ul>}
          {current && !others.length && <p>No other sessions are listed.</p>}
          {state.rows.length === 51 && <p className="text-sm">Showing up to 50 sessions. “Sign out all other devices” also applies to sessions not listed here.</p>}
        </>}
        {current && others.length > 0 && !state.loading && (
          <Button variant="secondary" busy={busy === 'all'} disabled={Boolean(busy)} onClick={() => void endSession()}>Sign out all other devices</Button>
        )}
        <button type="button" className="inline-flex min-h-11 items-center font-semibold underline disabled:opacity-50"
          disabled={state.loading || Boolean(busy)} onClick={reload}>Refresh devices</button>
        <p className="text-sm text-[#68645e]">Signing out stops that browser from refreshing its session or using Active devices. An access token already issued may still allow other account requests until it expires. Browser and platform are estimates; no IP address or location is shown.</p>
      </div>
    </Shell>
  )
}
