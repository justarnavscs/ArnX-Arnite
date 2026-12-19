import { articleId, coverFilename, coverOrigin, editorialCover } from '../src/lib/published-media.mjs'

const maxSize = 2 * 1024 * 1024
const signatures = {
  png: ['image/png', bytes => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
  jpeg: ['image/jpeg', bytes => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255],
  webp: ['image/webp', bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'],
  avif: ['image/avif', bytes => bytes.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(bytes.toString('ascii', 8, 12))],
}

async function boundedBytes(response) {
  const advertised = Number(response.headers.get('content-length'))
  if (!Number.isFinite(advertised) || advertised > maxSize || !response.body) throw new Error('Invalid image size')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxSize) throw new Error('Oversized image')
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } catch (error) {
    try { await reader.cancel() } catch { /* retain original status */ }
    throw error
  } finally {
    reader.releaseLock()
  }
}

export function blogCoverHandler({ env = process.env, request = fetch } = {}) {
  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD')
      return res.status(405).end()
    }
    const path = new URL(req.url, 'https://www.arnite.me').pathname
    const mediaRoute = path.match(/^\/media\/blog\/([^/]+)\/([^/]+)$/)
    const [, id, file] = mediaRoute || [null, req.query?.id, req.query?.file]
    if (typeof id !== 'string' || !articleId.test(id) || typeof file !== 'string' || !coverFilename.test(file)) {
      return res.status(404).end()
    }
    const uid = id.toLowerCase()
    try {
      const storageOrigin = coverOrigin(env.VITE_SUPABASE_URL)
      const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
      if (!storageOrigin || !key?.startsWith('sb_publishable_')) throw new Error('Missing public configuration')
      const rest = new URL('/rest/v1/arnite_posts', storageOrigin)
      rest.searchParams.set('select', 'id,cover_url,published')
      rest.searchParams.set('published', 'eq.true')
      rest.searchParams.set('id', 'eq.' + uid)
      rest.searchParams.set('limit', '1')
      const signal = AbortSignal.timeout(6500)
      const result = await request(rest, { headers:{ apikey:key }, credentials:'omit', redirect:'error', signal })
      if (!result.ok) throw new Error('Cover lookup unavailable')
      const [post] = await result.json()
      const image = post?.published === true && post.id === uid ? editorialCover(post.cover_url, storageOrigin) : ''
      if (!image || image.split('/').at(-1) !== file) return res.status(404).end()
      const format = file.split('.').at(-1).toLowerCase()
      const [type, isRaster] = signatures[format === 'jpg' ? 'jpeg' : format]
      const asset = await request(image, { credentials:'omit', redirect:'error', signal })
      if (asset.status === 404) return res.status(404).end()
      if (!asset.ok || asset.headers.get('content-type') !== type) throw new Error('Cover unavailable')
      const bytes = await boundedBytes(asset)
      if (!isRaster(bytes)) throw new Error('Invalid raster')
      res.setHeader('Content-Type', type)
      res.setHeader('Content-Length', String(bytes.length))
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300')
      return req.method === 'HEAD' ? res.status(200).end() : res.status(200).send(bytes)
    } catch {
      res.setHeader('Retry-After', '60')
      return res.status(503).end()
    }
  }
}

export default blogCoverHandler()
