import DOMPurify from 'dompurify'

export const postFields = 'id, title, summary, body_html, cover_url, cover_alt, published, created_at, like_count'
export const commentFields = 'id, author_name, body, created_at'
export const editors = ['owner', 'admin']
export const moderators = [...editors, 'moderator']
export const contributors = [...moderators, 'commenter']

export function safeCover(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

export function cleanArticle(html) {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'h2', 'h3', 'strong', 'em', 's', 'blockquote', 'ul', 'ol', 'li', 'code', 'pre', 'a', 'hr'],
    ALLOWED_ATTR: ['href', 'title'],
    ALLOW_DATA_ATTR: false,
  })
}
