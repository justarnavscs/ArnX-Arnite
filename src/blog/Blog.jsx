import { useEffect, useState } from 'react'
import { Heart } from 'lucide-react'
import './blog-interactions.css'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { coverOrigin, crawlableCoverPath } from '../lib/published-media.mjs'
import { useAuth } from '../auth/authContext'
import { canModerateComments, canWriteBlog } from '../auth/roles'
import { NewsletterSignup } from '../newsletter/Newsletter'
import { Alert, Shell } from '../auth/ui'
import { cleanArticle, commentFields, contributors, postFields, safeCover } from './content'

const input = 'w-full rounded-xl border border-black/15 bg-white p-3'
const action = 'rounded-lg border border-black/15 px-4 py-2 text-sm font-semibold disabled:opacity-50'

const coverStorageOrigin = coverOrigin(import.meta.env.VITE_SUPABASE_URL)

function Cover({ post, eager = false }) {
  const url = crawlableCoverPath(post.id, post.cover_url, coverStorageOrigin) || safeCover(post.cover_url)
  return url && <img src={url} referrerPolicy="no-referrer" alt={post.cover_alt || ''} loading={eager ? 'eager' : 'lazy'} decoding="async" className="mb-5 aspect-video w-full rounded-xl object-cover" />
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
    setBusy(kind)
    setError('')
    try {
      authResult(await operation)
      onSuccess?.()
      setRevision((n) => n + 1)
    } catch (error) {
      setError(error?.code === 'PT429' ? 'Too many changes. Wait a minute and try again.' : 'Couldn’t save that change. Refresh and try again.')
    } finally {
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

  return (
    <Shell title={post.title} subtitle={post.summary} wide>
      <Link className="mb-5 inline-block underline" href="/blog">All posts</Link>
      <Cover post={post} eager />
      <div className="arnite-article" dangerouslySetInnerHTML={{ __html: cleanArticle(post.body_html) }} />
      <section className="mt-10 space-y-4 border-t border-black/10 pt-6">
        <Alert>{error}</Alert>
        {(!canContribute || state.likeFailed) && <span>{post.like_count} likes</span>}
        {canContribute && !state.likeFailed && (
          <button className={action + ' blog-like'} disabled={Boolean(busy)} aria-busy={busy === 'like'} aria-pressed={liked}
            aria-label={'Like article, ' + post.like_count + (post.like_count === 1 ? ' like' : ' likes')} onClick={() => change('like', liked
              ? supabase.from('arnite_likes').delete().eq('post_id', id).eq('user_id', userId)
              : supabase.from('arnite_likes').insert({ post_id: id }), () => setState(current =>
                current.post?.id === id
                  ? { ...current, liked: !liked, post: { ...current.post, like_count: Math.max(0, current.post.like_count + (liked ? -1 : 1)) } }
                  : current))}>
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
            <textarea id="comment" rows={3} className={input} maxLength={2000} required value={body} onChange={(e) => setBody(e.target.value)} />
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
