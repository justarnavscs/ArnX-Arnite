import DOMPurify from 'dompurify'
import { safePublicUrl } from '../lib/public-url'

export const postFields = 'id, title, summary, body_html, cover_url, cover_alt, published, created_at, like_count'
export const commentFields = 'id, author_name, body, created_at'
export const editors = ['owner', 'admin']
export const moderators = [...editors, 'moderator']
export const contributors = [...moderators, 'commenter']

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
