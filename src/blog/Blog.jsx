import { useEffect, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { useAuth } from '../auth/authContext'
import { NewsletterSignup } from '../newsletter/Newsletter'
import { Alert, Shell } from '../auth/ui'
import { cleanArticle, commentFields, contributors, editors, moderators, postFields, safeCover } from './content'

const input = 'w-full rounded-xl border border-black/15 bg-white p-3'
const action = 'rounded-lg border border-black/15 px-4 py-2 text-sm font-semibold disabled:opacity-50'

function Cover({ post }) {
  const url = safeCover(post.cover_url)
  return url && <img src={url} referrerPolicy="no-referrer" alt={post.cover_alt} className="mb-5 aspect-video w-full rounded-xl object-cover" />
}

export default function Blog({ id }) {
  const { user, role, status, acknowledged } = useAuth()
  const [state, setState] = useState({ loading: true })
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [search, setSearch] = useState('')
  const [oldestFirst, setOldestFirst] = useState(false)
  const canContribute = acknowledged && contributors.includes(role)
  const userId = status === 'ready' && acknowledged ? user.id : null

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const query = supabase.from('arnite_posts').select(postFields).eq('published', true)
        if (!id) {
          const posts = authResult(await query.order('created_at', { ascending: false }).limit(100))
          if (active) setState({ posts })
          return
        }
        const post = authResult(await query.eq('id', id).maybeSingle())
        if (!post) { if (active) setState({}); return }
        const [comments, like] = await Promise.all([
          supabase.from('arnite_comments').select(commentFields).eq('post_id', id).order('created_at', { ascending: false }).limit(100),
          userId ? supabase.from('arnite_likes').select('post_id').eq('post_id', id).maybeSingle() : { data: null },
        ])
        const next = { post, comments: authResult(comments), liked: Boolean(authResult(like)) }
        if (active) setState(next)
      } catch {
        if (active) setState({ failed: true })
      }
    }
    void load()
    return () => { active = false }
  }, [id, revision, userId])

  async function change(operation, onSuccess) {
    setBusy(true)
    setError('')
    try {
      authResult(await operation)
      onSuccess?.()
      setRevision((n) => n + 1)
    } catch (error) {
      setError(error?.code === 'PT429' ? 'Too many changes. Wait a minute and try again.' : 'Couldn’t save that change. Refresh and try again.')
    } finally {
      setBusy(false)
    }
  }

  if (state.loading) return <Shell title="Blog" wide><p role="status">Loading published posts…</p><div aria-hidden="true" className="mt-4 grid gap-5 sm:grid-cols-2">{[0, 1].map((item) => <div key={item} className="min-h-40 rounded-2xl border border-black/10 bg-white/60" />)}</div></Shell>
  if (state.failed) return <Shell title="Blog" wide><Alert>Couldn’t load the blog.</Alert><button type="button" className={action + ' mt-4'} onClick={() => setRevision((n) => n + 1)}>Try again</button></Shell>

  const tokens = search.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const visiblePosts = (state.posts || []).filter((post) => {
    const text = [post.title, post.summary].filter(Boolean).join(' ').toLocaleLowerCase()
    return tokens.every((token) => text.includes(token))
  })
  if (oldestFirst) visiblePosts.reverse()

  if (!id) return (
    <Shell title="Blog" wide>
      {acknowledged && editors.includes(role) && <Link className="mb-5 inline-block font-semibold underline" href="/editor">Open blog editor</Link>}
      {acknowledged && role === 'owner' && <Link className="mb-5 ml-4 inline-block font-semibold underline" href="/newsletter-admin">Email campaigns</Link>}
      <NewsletterSignup />
      <div className="my-6 flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 font-semibold">Search published posts
          <input type="search" className={input + ' mt-1'} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Title or description" />
        </label>
        <label className="font-semibold">Sort
          <select className={input + ' mt-1'} value={oldestFirst ? 'oldest' : 'newest'} onChange={(event) => setOldestFirst(event.target.value === 'oldest')}>
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
          </select>
        </label>
      </div>
      <p aria-live="polite" aria-atomic="true" className="mb-4 text-sm">{visiblePosts.length} of {state.posts?.length || 0} loaded posts</p>
      {!state.posts?.length ? <p>No posts have been published yet.</p> : !visiblePosts.length && <p>No matching posts. <button type="button" className="underline" onClick={() => setSearch('')}>Clear search</button></p>}
      <div className="grid gap-5 sm:grid-cols-2">
        {visiblePosts.map((post) => (
          <article key={post.id} className="rounded-2xl border border-black/10 bg-white p-5">
            <Cover post={post} />
            <h2 className="text-xl font-bold"><Link href={`/blog/${post.id}`} className="hover:underline">{post.title}</Link></h2>
            <p className="mt-2">{post.summary}</p>
          </article>
        ))}
      </div>
    </Shell>
  )

  const { post, comments, liked } = state
  if (!post) return <Shell title="Post unavailable"><Link className="underline" href="/blog">Back to the blog</Link></Shell>

  return (
    <Shell title={post.title} subtitle={post.summary} wide>
      <Link className="mb-5 inline-block underline" href="/blog">All posts</Link>
      <Cover post={post} />
      <div className="arnite-article" dangerouslySetInnerHTML={{ __html: cleanArticle(post.body_html) }} />
      <section className="mt-10 space-y-4 border-t border-black/10 pt-6">
        <Alert>{error}</Alert>
        {!canContribute && <span>{post.like_count} likes</span>}
        {canContribute && (
          <button className={action} disabled={busy} aria-pressed={liked} onClick={() => change(liked
            ? supabase.from('arnite_likes').delete().eq('post_id', id).eq('user_id', userId)
            : supabase.from('arnite_likes').insert({ post_id: id }))}>
            {liked ? 'Unlike' : 'Like'} · {post.like_count}
          </button>
        )}
        <h2 className="text-xl font-bold">Comments</h2>
        {!userId && (status === 'ready'
          ? <Link href="/account" className="underline">Review the account policies to like or comment</Link>
          : <Link href="/signin" className="underline">Sign in to like or comment</Link>)}
        {canContribute && (
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault()
            if (body.trim()) void change(supabase.from('arnite_comments').insert({ post_id: id, body: body.trim() }), () => setBody(''))
          }}>
            <label htmlFor="comment" className="block font-semibold">Write a comment</label>
            <textarea id="comment" rows={3} className={input} maxLength={2000} required value={body} onChange={(e) => setBody(e.target.value)} />
            <button className={action} disabled={busy || !body.trim()}>Post comment</button>
          </form>
        )}
        {comments.map((comment) => (
          <article key={comment.id} className="rounded-xl bg-white p-4">
            <p className="font-semibold">{comment.author_name}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{comment.body}</p>
            {acknowledged && moderators.includes(role) && (
              <button className="mt-2 text-sm underline" disabled={busy} onClick={() => {
                if (window.confirm('Remove this comment?')) void change(supabase.from('arnite_comments').delete().eq('id', comment.id))
              }}>Remove comment</button>
            )}
          </article>
        ))}
      </section>
    </Shell>
  )
}
