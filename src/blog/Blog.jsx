import { useEffect, useRef, useState } from 'react'
import { Heart } from 'lucide-react'
import './blog-interactions.css'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { coverOrigin, crawlableCoverPath } from '../lib/published-media.mjs'
import { useAuth } from '../auth/authContext'
import { canModerateComments, canWriteBlog } from '../auth/roles'
import { NewsletterSignup } from '../newsletter/Newsletter'
import { Alert, Shell } from '../auth/ui'
import { cleanArticle, commentFields, contributors, loadPublicPostCards, postFields, safeCover } from './content'

const input = 'w-full rounded-xl border border-black/15 bg-white p-3'
const action = 'rounded-lg border border-black/15 px-4 py-2 text-sm font-semibold disabled:opacity-50'

const coverStorageOrigin = coverOrigin(import.meta.env.VITE_SUPABASE_URL)

function Cover({ post, eager = false, interactive = false }) {
  const url = crawlableCoverPath(post.id, post.cover_url, coverStorageOrigin) || safeCover(post.cover_url)
  return url && <img src={url} referrerPolicy="no-referrer" alt={post.cover_alt || ''} loading={eager ? 'eager' : 'lazy'} draggable={!interactive} decoding="async" className="mb-5 aspect-video w-full rounded-xl object-cover" />
}

// Only the image is a gesture surface. Reading, selecting text, scrolling,
// pinch zoom and links elsewhere keep their native browser behavior.
function ArticleCover({ post, enabled, onLike, pulse }) {
  const gesture = useRef({ down: null, previous: null })
  const url = crawlableCoverPath(post.id, post.cover_url, coverStorageOrigin) || safeCover(post.cover_url)
  if (!url) return null
  if (!enabled) return <Cover post={post} eager />
  function clear() { gesture.current = { down: null, previous: null } }
  function start(event) {
    if (!event.isPrimary || event.button !== 0) { clear(); return }
    gesture.current.down = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now(), type: event.pointerType }
  }
  function move(event) {
    const down = gesture.current.down
    if (down && (down.id !== event.pointerId || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 12)) clear()
  }
  function finish(event) {
    const { down, previous } = gesture.current
    const now = performance.now()
    if (!event.isPrimary || !down || down.id !== event.pointerId || now - down.at > 300 ||
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > 12) { clear(); return }
    const tap = { x: event.clientX, y: event.clientY, at: now, type: event.pointerType }
    if (previous && now - previous.at <= 325 && tap.type === previous.type &&
      Math.hypot(tap.x - previous.x, tap.y - previous.y) <= 28) {
      clear()
      onLike()
    } else {
      gesture.current = { down: null, previous: tap }
    }
  }
  return <figure className="blog-reaction-cover">
    <div className="blog-like-surface" onPointerDown={start} onPointerMove={move}
      onPointerUp={finish} onPointerCancel={clear} onPointerLeave={event => {
        if (gesture.current.down || event.pointerType === 'mouse') clear()
      }} onContextMenu={clear}>
      <Cover post={post} eager interactive />
      {pulse > 0 && <div key={pulse} className="blog-heart-confirmation" aria-hidden="true"><Heart size={52} fill="currentColor" /></div>}
    </div>
    <figcaption className="blog-reaction-hint">Double-tap or double-click the image to like. You can also use the Like button below.</figcaption>
  </figure>
}

function BlogLoading({ detail }) {
  // The server-rendered reading view is already useful; leave it visible alone.
  if (document.getElementById('public-reading')) return null
  return <Shell title="Blog" wide>
    <p role="status">Loading {detail ? 'article' : 'articles'}…</p>
    <div className="blog-skeleton" aria-hidden="true">
      <span /><span /><span />
    </div>
  </Shell>
}

function PostSearch({ query, setQuery }) {
  return <details className="blog-search mb-5">
    <summary>Find an article</summary>
    <label htmlFor="blog-search" className="mt-3 block font-semibold">Search titles and descriptions</label>
    <div className="mt-2 flex flex-wrap gap-2">
      <input id="blog-search" type="search" className="min-h-11 min-w-0 flex-1 rounded-xl border border-black/20 bg-white px-3" maxLength={100}
        value={query} onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" className={action} onClick={() => {
        setQuery('')
        document.getElementById('blog-search')?.focus()
      }}>Clear search</button>}
    </div>
  </details>
}

export default function Blog({ id }) {
  const { user, role, status, acknowledged } = useAuth()
  const [state, setState] = useState({ loading: true })
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [likePulse, setLikePulse] = useState(0)
  const mutationLock = useRef(false)
  const canContribute = acknowledged && contributors.includes(role)
  const userId = status === 'ready' && acknowledged ? user.id : null

  // The public list is identical for every reader; it does not refetch when
  // authentication or private profile checks finish. Detail reads still do.
  useEffect(() => {
    if (id) return
    const controller = new AbortController()
    void loadPublicPostCards(controller.signal).then(posts => {
      if (!controller.signal.aborted) setState({ posts })
    }).catch(() => {
      if (!controller.signal.aborted) setState({ failed: true })
    })
    return () => controller.abort()
  }, [id])

  useEffect(() => {
    if (!id) return
    let active = true
    async function load() {
      try {
        const query = supabase.from('arnite_posts').select(postFields).eq('published', true)
        const post = authResult(await query.eq('id', id).maybeSingle())
        if (!post) { if (active) setState({}); return }
        const [comments, like] = await Promise.all([
          supabase.from('arnite_comments').select(commentFields).eq('post_id', id).order('created_at', { ascending: false }).limit(100),
          userId ? supabase.from('arnite_likes').select('post_id').eq('post_id', id).maybeSingle() : { data: null },
        ])
        const next = {
          post, comments: comments.data || [], liked: Boolean(like.data),
          commentsFailed: Boolean(comments.error), likeFailed: Boolean(like.error),
        }
        if (active) setState(next)
      } catch {
        if (active) setState({ failed: true })
      }
    }
    void load()
    return () => { active = false }
  }, [id, revision, userId])

  // Keep the initial public HTML readable if the interactive request fails.
  useEffect(() => {
    if (!state.loading && !state.failed) document.getElementById('public-reading')?.remove()
  }, [state.loading, state.failed])

  async function change(kind, operation, onSuccess) {
    if (mutationLock.current) return
    mutationLock.current = true
    setBusy(kind)
    setError('')
    try {
      authResult(await operation)
      onSuccess?.()
      setRevision((n) => n + 1)
    } catch (error) {
      if (kind === 'like' && error?.code === '23505') {
        // A concurrent tab already inserted this like; reconcile with the server.
        setRevision(n => n + 1)
      } else {
        setError(error?.code === 'PT429' ? 'Too many changes. Wait a minute and try again.' :
          kind === 'comment' && error?.code === 'PT422' ? 'Please remove offensive language and try again. Your comment is still here.' :
          'Couldn’t save that change. Refresh and try again.')
      }
    } finally {
      mutationLock.current = false
      setBusy(null)
    }
  }

  if (state.loading) return <BlogLoading detail={Boolean(id)} />
  if (state.failed) return <Shell title="Blog" wide><Alert>Couldn’t load the blog. Try refreshing.</Alert></Shell>

  if (!id) {
    const posts = state.posts || []
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const visiblePosts = terms.length ? posts.filter(post => {
      const text = (post.title + ' ' + (post.summary || '')).toLocaleLowerCase()
      return terms.every(term => text.includes(term))
    }) : posts
    return (
    <Shell title="Blog" wide>
      {acknowledged && canWriteBlog(role) && <Link className="mb-5 inline-block font-semibold underline" href="/editor">{role === 'writer' ? 'Open my drafts' : 'Open blog editor'}</Link>}
      {acknowledged && role === 'moderator' && <p className="mb-5 text-sm text-[#68645e]">Open a published article to review comments and remove any that break the rules.</p>}
      {acknowledged && role === 'owner' && <Link className="mb-5 ml-4 inline-block font-semibold underline" href="/newsletter-admin">Email campaigns</Link>}
      <NewsletterSignup />
      {!posts.length && <p>No posts have been published yet.</p>}
      {!!posts.length && <PostSearch query={query} setQuery={setQuery} />}
      {!!terms.length && <p role="status" className="mb-4">{visiblePosts.length ? visiblePosts.length + (visiblePosts.length === 1 ? ' matching article' : ' matching articles') : 'No matching articles.'}</p>}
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
  }

  const { post, comments, liked } = state
  if (!post) return <Shell title="Post unavailable"><Link className="underline" href="/blog">Back to the blog</Link></Shell>

  function setLike(next) {
    if (!canContribute || state.likeFailed || busy || mutationLock.current) return
    if (next === liked) {
      if (next) setLikePulse(n => n + 1)
      return
    }
    void change('like', next
      ? supabase.from('arnite_likes').insert({ post_id: id })
      : supabase.from('arnite_likes').delete().eq('post_id', id).eq('user_id', userId), () => {
      setState(current => current.post?.id === id
        ? { ...current, liked: next, post: { ...current.post, like_count: Math.max(0, current.post.like_count + (next ? 1 : -1)) } }
        : current)
      if (next) setLikePulse(n => n + 1)
    })
  }

  return (
    <Shell title={post.title} subtitle={post.summary} wide>
      <Link className="mb-5 inline-block underline" href="/blog">All posts</Link>
      <ArticleCover key={id} post={post} enabled={canContribute && !state.likeFailed} pulse={likePulse} onLike={() => setLike(true)} />
      <div className="arnite-article" dangerouslySetInnerHTML={{ __html: cleanArticle(post.body_html) }} />
      <section className="mt-10 space-y-4 border-t border-black/10 pt-6">
        <Alert>{error}</Alert>
        {(!canContribute || state.likeFailed) && <span>{post.like_count} likes</span>}
        {canContribute && !state.likeFailed && (
          <button className={action + ' blog-like'} disabled={Boolean(busy)} aria-busy={busy === 'like'} aria-pressed={liked}
            aria-label={'Like article, ' + post.like_count + (post.like_count === 1 ? ' like' : ' likes')} onClick={() => setLike(!liked)}>
            <Heart aria-hidden="true" size={18} className="blog-like-heart" />
            <span>{busy === 'like' ? 'Saving…' : liked ? 'Liked' : 'Like'} · {post.like_count}</span>
          </button>
        )}
        {busy && <span role="status" className="sr-only">{busy === 'like' ? 'Saving like.' : busy === 'comment' ? 'Posting comment.' : 'Removing comment.'}</span>}
        <h2 className="text-xl font-bold">Comments</h2>
        {!userId && (status === 'ready'
          ? <Link href="/account" className="underline">Review the account policies to like or comment</Link>
          : <Link href="/signin" className="underline">Sign in to like or comment</Link>)}
        {canContribute && (
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault()
            if (body.trim()) void change('comment', supabase.from('arnite_comments').insert({ post_id: id, body: body.trim() }), () => setBody(''))
          }}>
            <label htmlFor="comment" className="block font-semibold">Write a comment</label>
            <p id="comment-guidelines" className="text-sm text-[#68645e]">Keep the discussion respectful. Offensive language is not allowed.</p>
            <textarea id="comment" aria-describedby="comment-guidelines" rows={3} className={input} maxLength={2000} required value={body} onChange={(e) => setBody(e.target.value)} />
            <button className={action} disabled={Boolean(busy) || !body.trim()} aria-busy={busy === 'comment'}>{busy === 'comment' ? 'Posting…' : 'Post comment'}</button>
          </form>
        )}
        {(state.commentsFailed || state.likeFailed) && <p role="status">
          Some reactions or comments couldn’t load.{' '}
          <button type="button" className="underline" onClick={() => setRevision(n => n + 1)}>Retry</button>
        </p>}
        {comments.map((comment) => (
          <article key={comment.id} className="rounded-xl bg-white p-4">
            <p className="font-semibold">{comment.author_name}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{comment.body}</p>
            {acknowledged && canModerateComments(role) && (
              <button className="mt-2 text-sm underline" disabled={Boolean(busy)} onClick={() => {
                if (window.confirm('Remove this comment?')) void change('remove', supabase.from('arnite_comments').delete().eq('post_id', id).eq('id', comment.id))
              }}>Remove comment</button>
            )}
          </article>
        ))}
      </section>
    </Shell>
  )
}
