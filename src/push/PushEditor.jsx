import { useEffect, useState } from 'react'
import { Alert, Button, Field, Shell } from '../auth/ui'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { pushAction, pushConfig } from './api'

export default function PushEditor() {
  const [config, setConfig] = useState(null)
  const [posts, setPosts] = useState([])
  const [kind, setKind] = useState('post')
  const [postId, setPostId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const selected = posts.find((post) => post.id === postId)
  const heading = kind === 'post' ? selected?.title.trim().slice(0, 120) : title.trim()
  const message = kind === 'post' ? selected?.summary.trim().slice(0, 200) : body.trim()

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const settings = await pushConfig(controller.signal)
        const published = authResult(await supabase.from('arnite_posts').select('id,title,summary').eq('published', true)
          .order('created_at', { ascending: false }).limit(35).abortSignal(controller.signal))
        if (!controller.signal.aborted) { setConfig(settings); setPosts(published) }
      } catch { if (!controller.signal.aborted) setError('Couldn’t load the browser sender. Try refreshing.') }
    }
    void load()
    return () => controller.abort()
  }, [])

  async function send(event) {
    event.preventDefault()
    if (busy || !config?.enabled || !heading || !message ||
      !window.confirm('Send this notification now to browsers that opted in? This is not an email.')) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(await pushAction('broadcast', { kind, postId, title, body, requestId: crypto.randomUUID() }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The send outcome was not confirmed. Do not retry immediately.')
    } finally { setBusy(false) }
  }

  return (
    <Shell title="Browser notification sender" subtitle="Owner only. A manual send doesn’t publish an article or send email.">
      <div className="space-y-4">
        <Link className="font-semibold underline" href="/admin">Back to admin</Link>
        <Alert>{error}</Alert>
        <p className="text-sm">Limit: one broadcast every five minutes, to up to 64 opted-in browsers. Each account can register up to four browsers.</p>
        {!config?.enabled && <p role="status">{config ? 'Browser push isn’t configured; sending is disabled.' : 'Checking sender configuration…'}</p>}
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
          <Button type="submit" busy={busy} disabled={!config?.enabled || !heading || !message}>Send browser notification</Button>
        </form>
        {result && <p role="status" className="rounded-xl border p-4 text-sm">
          Attempted {result.attempted}: {result.accepted} accepted by push services, {result.expired} expired,
          {' '}{result.failed} failed or timed out. {result.cleanupFailures > 0 && 'Some expired subscriptions could not be removed.'}
          {' '}Acceptance does not confirm that a notification appeared on a device.
        </p>}
      </div>
    </Shell>
  )
}
