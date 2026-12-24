import { crawlableCoverPath, escapeMarkup } from '../src/lib/published-media.mjs'

import { bookPaths } from '../src/lib/book-paths.mjs'

const origin = 'https://www.arnite.me'
const watchPath = '/videos/shopx-trp.html'
const permanentPaths = ['/', '/books.html', '/blog', '/projects/jarvis.html', watchPath, '/guides/shopx-offline-checkout.html', ...bookPaths]
const videoSitemap = '<video:video>' +
  '<video:thumbnail_loc>' + origin + '/videos/shopx-trp-solo-thumbnail.jpg</video:thumbnail_loc>' +
  '<video:title>ShopX TRP Solo: Offline Checkout Demo</video:title>' +
  '<video:description>A 35-second sample-data demo of an offline ₹210 checkout, receipt and stock update.</video:description>' +
  '<video:content_loc>' + origin + '/videos/shopx-trp-solo-offline-demo.mp4</video:content_loc>' +
  '<video:duration>35</video:duration></video:video>'
const postId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function sitemapDocument(posts, storageOrigin) {
  if (!Array.isArray(posts)) throw new TypeError('Expected published post list')
  const paths = new Map(permanentPaths.map(path => [path, '']))
  for (const post of posts) {
    if (post?.published !== true || typeof post.id !== 'string' || !postId.test(post.id)) continue
    const path = '/blog/' + post.id.toLowerCase()
    const media = crawlableCoverPath(post.id, post.cover_url, storageOrigin)
    const cover = media ? origin + media : ''
    if (!paths.has(path) || (!paths.get(path) && cover)) paths.set(path, cover)
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n' +
    [...paths].map(([path, cover]) => '  <url><loc>' + origin + path + '</loc>' +
      (cover ? '<image:image><image:loc>' + escapeMarkup(cover) + '</image:loc></image:image>' : '') +
      (path === watchPath ? videoSitemap : '') + '</url>').join('\n') +
    '\n</urlset>\n'
}

export function sitemapHandler({ env = process.env, request = fetch } = {}) {
  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD')
      return res.status(405).end()
    }
    try {
      const url = new URL(env.VITE_SUPABASE_URL)
      const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
      if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) ||
          url.href !== url.origin + '/' || !key?.startsWith('sb_publishable_')) throw new Error('Missing configuration')
      const rest = new URL('/rest/v1/arnite_posts', url)
      rest.searchParams.set('select', 'id,published,cover_url')
      rest.searchParams.set('published', 'eq.true')
      rest.searchParams.set('order', 'created_at.desc,id.asc')
      rest.searchParams.set('limit', '1000')
      const response = await request(rest, {
        headers: { apikey: key }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw new Error('Post list unavailable')
      const xml = sitemapDocument(await response.json(), url.origin)
      res.setHeader('Content-Type', 'application/xml; charset=utf-8')
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300')
      return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(xml)
    } catch {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Retry-After', '60')
      return res.status(503).end()
    }
  }
}

export default sitemapHandler()
