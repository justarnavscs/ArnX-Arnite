import { useCallback, useEffect, useState, useRef } from 'react'
import { BROADCAST_SECONDS, formatWait, recentBroadcast } from './cooldown'
import { Alert, Button, Field, Shell } from '../auth/ui'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { pushAction, pushConfig } from './api'
import { useAuth } from '../auth/authContext'
import PushStepUp from './PushStepUp'

export default function PushEditor() {
  const { user, role } = useAuth()
  const isOwner = role === 'owner'
  const [stepUp, setStepUp] = useState(false)
  const [notice, setNotice] = useState('')
  const [config, setConfig] = useState(null)
  const [posts, setPosts] = useState([])
  const [kind, setKind] = useState('post')
  const [postId, setPostId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [remaining, setRemaining] = useState(0)
  const [previous, setPrevious] = useState(null)
  const [checking, setChecking] = useState(true)
  const deadline = useRef(0)
  const pending = useRef(false)
  const pause = useCallback(seconds => {
    deadline.current = Date.now() + 1000 * seconds
    setRemaining(seconds)
  }, [])

  const readHistory = useCallback(async () => {
    if (!isOwner) return null
    try {
      const result = await supabase.rpc('arnite_owner_notification_activity').abortSignal(AbortSignal.timeout(5000))
      return recentBroadcast(authResult(result))
    } catch { return null }
  }, [isOwner])

  useEffect(() => {
    let active = true
    const check = async () => {
      const last = await readHistory()
      if (!active) return
      if (last && !pending.current) {
        setPrevious(last)
        if (last.retryAfter > 0 && Date.now() > deadline.current) pause(last.retryAfter)
      }
      setChecking(false)
    }
    void check()
    const refresh = () => { if (!document.hidden) void check() }
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; document.removeEventListener('visibilitychange', refresh) }
  }, [pause, readHistory])

  const cooling = remaining > 0
  useEffect(() => {
    if (!cooling) return
    const timer = setInterval(() => setRemaining(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))), 500)
    return () => clearInterval(timer)
  }, [cooling])
  const selected = posts.find((post) => post.id === postId)
  const heading = kind === 'post' ? selected?.title.trim().slice(0, 120) : title.trim()
  const message = kind === 'post' ? selected?.summary.trim().slice(0, 200) : body.trim()

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const settings = await pushConfig(controller.signal)
        const published = authResult(await supabase.from('arnite_posts').select('id,title,summary').eq('published', true)
          .order('created_at', { ascending: false }).limit(100).abortSignal(controller.signal))
        if (!controller.signal.aborted) { setConfig(settings); setPosts(published) }
      } catch { if (!controller.signal.aborted) setError('Couldn’t load the browser sender. Try refreshing.') }
    }
    void load()
    return () => controller.abort()
  }, [])

  async function send(event) {
    event.preventDefault()
    if (busy || stepUp || pending.current || checking || cooling || !config?.enabled || !heading || !message ||
      !window.confirm('Send this notification now to browsers that opted in? This is not an email.')) return
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    setResult(null)
    try {
      const report = await pushAction('broadcast', { kind, postId, title, body, requestId: crypto.randomUUID() })
      setResult(report)
      const last = await readHistory()
      pause(last?.retryAfter || BROADCAST_SECONDS)
    } catch (reason) {
      if (reason.stepUpRequired) {
        setStepUp(true)
      } else if (reason.retryAfter) {
        const last = reason.cooldown ? await readHistory() : null
        pause(last?.retryAfter || reason.retryAfter)
      } else {
        const last = await readHistory()
        if (last?.retryAfter) pause(last.retryAfter)
        setError(isOwner ? 'The send was not confirmed. Check notification activity in Admin before retrying.'
          : 'The send was not confirmed. Ask the owner to check before retrying.')
      }
    } finally { pending.current = false; setBusy(false) }
  }

  return (
    <Shell title="Browser notification sender" subtitle="A manual send doesn’t publish an article or send email.">
      <div className="space-y-4">
        <Link className="font-semibold underline" href={isOwner ? '/admin' : '/account'}>{isOwner ? 'Back to admin' : 'Back to account'}</Link>
        <Alert>{error}</Alert>
        <Alert kind="info">{notice}</Alert>
        {stepUp && user && <PushStepUp key={user.id} userId={user.id} onCancel={() => setStepUp(false)}
          onVerified={() => { setStepUp(false); setNotice('Browser verified. Review the message and press Send again when ready.') }} />}
        <p className="text-sm">Limit: one broadcast every five minutes, to up to 64 opted-in browsers. Each account can register up to four browsers.</p>
        {!config?.enabled && <p role="status">{config ? 'Browser push isn’t configured; sending is disabled.' : 'Checking sender configuration…'}</p>}
        {checking && <p role="status">Checking recent sends…</p>}
        {cooling && <div className="rounded-2xl border border-sky-800/20 bg-white/70 p-4">
          <p className="font-bold tabular-nums" role="timer">Next send in {formatWait(remaining)}</p>
          <p className="text-sm">You can edit your message while you wait. Nothing will send automatically.</p>
        </div>}
        {!result && previous?.attempted != null && previous?.accepted != null && <p className="text-sm">Push services accepted the last broadcast for {previous.accepted} of {previous.attempted} browsers. The current audience can change.</p>}
        <form className="space-y-4" onSubmit={send}>
          <label className="block text-sm font-semibold">Notification type
            <select className="mt-2 w-full rounded-xl border p-3" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="post">Published blog article</option>
              <option value="update">Studio update</option>
            </select>
          </label>
          {kind === 'post' ? <label className="block text-sm font-semibold">Published article
            <select className="mt-2 w-full rounded-xl border p-3" value={postId} onChange={(event) => setPostId(event.target.value)} required>
              <option value="">Choose an article</option>
              {posts.map((post) => <option key={post.id} value={post.id}>{post.title}</option>)}
            </select>
          </label> : <>
            <Field id="push-title" label="Notification title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required />
            <Field id="push-body" label="Notification text" value={body} onChange={(event) => setBody(event.target.value)} maxLength={200} required />
          </>}
          <section aria-label="Notification preview" className="rounded-xl border p-4 [overflow-wrap:anywhere]">
            <p className="text-xs font-semibold uppercase">Preview · Arnite</p>
            <p className="mt-2 font-bold">{heading || 'Notification title'}</p>
            <p className="mt-1 text-sm">{message || 'Notification text'}</p>
            <p className="mt-2 text-xs">{kind === 'post' ? 'Opens the public article' : 'Opens the Arnite homepage'}</p>
          </section>
          <Button type="submit" busy={busy} disabled={stepUp || checking || cooling || !config?.enabled || !heading || !message}>Send browser notification</Button>
        </form>
        {result?.attempted === 0 && <p>No eligible subscriptions were found. Turn on browser notifications from the account page on the receiving device.</p>}
        {result && <p role="status" className="rounded-xl border p-4 text-sm">
          Attempted {result.attempted}: {result.accepted} accepted by push services, {result.expired} expired,
          {' '}{result.failed} failed or timed out. {result.cleanupFailures > 0 && 'Some expired subscriptions could not be removed.'}
          {' '}Acceptance does not confirm that a notification appeared on a device.
        </p>}
      </div>
    </Shell>
  )
}
