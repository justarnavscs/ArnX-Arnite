// Only stable, unsigned raster covers in this site's public editorial bucket.
// This validates references for indexing; it never fetches or proxies a CMS URL.
const publicCoverPath = /^\/storage\/v1\/object\/public\/arnite-blog-covers\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:webp|png|jpe?g|avif)$/i

export function editorialCover(value, storageOrigin) {
  if (typeof value !== 'string' || value.length > 2048 || !storageOrigin) return ''
  try {
    const url = new URL(value)
    if (url.origin !== storageOrigin || url.protocol !== 'https:' || !publicCoverPath.test(url.pathname) ||
      value !== url.origin + url.pathname) return ''
    return url.href
  } catch {
    return ''
  }
}

export const escapeMarkup = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch])

export const articleId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
export const coverFilename = /^[a-z0-9_-]{1,180}\.(?:webp|png|jpe?g|avif)$/i

export function coverOrigin(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(value)) return ''
  return new URL(value).origin
}

export function crawlableCoverPath(id, value, storageOrigin) {
  if (typeof id !== 'string' || !articleId.test(id)) return ''
  const cover = editorialCover(value, storageOrigin)
  const file = cover.split('/').at(-1)
  return cover && coverFilename.test(file) ? '/media/blog/' + id.toLowerCase() + '/' + file : ''
}
