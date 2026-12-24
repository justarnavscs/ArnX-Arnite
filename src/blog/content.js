import DOMPurify from 'dompurify'
import { safePublicUrl } from '../lib/public-url'

// Index cards are public and do not need body text or reaction state.
// Never attach the current account's access token to this anonymous read.
export async function loadPublicPostCards(signal) {
  const request = new URL('/rest/v1/arnite_posts', import.meta.env.VITE_SUPABASE_URL)
  request.searchParams.set('select', 'id,title,summary,cover_url,cover_alt,published,created_at')
  request.searchParams.set('published', 'eq.true')
  request.searchParams.set('order', 'created_at.desc,id.asc')
  request.searchParams.set('limit', '100')
  const response = await fetch(request, {
    headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
  })
  if (!response.ok) throw new Error('Blog unavailable')
  const rows = await response.json()
  if (!Array.isArray(rows)) throw new Error('Invalid blog response')
  return rows.filter(row => row?.published === true && typeof row.id === 'string')
    .map(({ id, title, summary, cover_url, cover_alt, published, created_at }) =>
      ({ id, title, summary, cover_url, cover_alt, published, created_at }))
}

export const postFields = 'id, title, summary, body_html, cover_url, cover_alt, published, created_at, like_count'
export const commentFields = 'id, author_name, body, created_at'
export const contributors = ['owner', 'admin', 'moderator', 'commenter']

export function safeCover(value) {
  return safePublicUrl(value, { allowRelative: false })
}

export function cleanArticle(html) {
  if (!DOMPurify.isSupported) return ''
  const article = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'h2', 'h3', 'strong', 'em', 's', 'blockquote', 'ul', 'ol', 'li', 'code', 'pre', 'a', 'hr'],
    ALLOWED_ATTR: ['href', 'title'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  for (const link of article.querySelectorAll('a[href]')) {
    const href = safePublicUrl(link.getAttribute('href'))
    if (href) link.setAttribute('href', href)
    else link.removeAttribute('href')
  }
  const container = document.createElement('div')
  container.append(article)
  return container.innerHTML
}
