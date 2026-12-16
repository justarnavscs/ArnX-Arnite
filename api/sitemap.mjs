const origin = 'https://www.arnite.me'
const permanentPaths = ['/', '/blog', '/projects/jarvis.html', '/videos/shopx-trp.html']
const postId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function sitemapDocument(posts) {
  if (!Array.isArray(posts)) throw new TypeError('Expected published post list')
  const paths = new Set(permanentPaths)
  for (const post of posts) {
    if (post?.published !== true || typeof post.id !== 'string' || !postId.test(post.id)) continue
    paths.add('/blog/' + post.id.toLowerCase())
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    [...paths].map(path => '  <url><loc>' + origin + path + '</loc></url>').join('\n') +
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
      rest.searchParams.set('select', 'id,published')
      rest.searchParams.set('published', 'eq.true')
      rest.searchParams.set('order', 'created_at.desc,id.asc')
      rest.searchParams.set('limit', '1000')
      const response = await request(rest, {
        headers: { apikey: key }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw new Error('Post list unavailable')
      const xml = sitemapDocument(await response.json())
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
