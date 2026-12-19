import assert from 'node:assert/strict'
import test from 'node:test'
import { sitemapDocument, sitemapHandler } from '../../api/sitemap.mjs'

const publishedId = 'b0e8800b-a060-487a-b5a8-3bd2868f8dc9'
const draftId = '80714426-907a-4e58-a53f-e3f56a3b4de7'
const rows = [
  { id: publishedId, published: true },
  { id: publishedId.toUpperCase(), published: true },
  { id: draftId, published: false },
  { id: '</loc><evil>', published: true },
]
const env = {
  VITE_SUPABASE_URL: 'https://arnitefixture.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_mock',
}

function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value },
    status(code) { this.code = code; return this }, send(body) { this.body = body }, end() {} }
}

test('sitemap lists public blog paths from published rows only', () => {
  const xml = sitemapDocument(rows)
  assert.match(xml, /https:\/\/www\.arnite\.me\/blog<\/loc>/)
  assert.equal(xml.match(new RegExp(publishedId, 'gu')).length, 1)
  assert.equal(xml.includes(draftId), false)
  assert.equal(xml.includes('<evil>'), false)
})

test('sitemap reads only safe public fields using a publishable key', async () => {
  let reads = 0
  const handle = sitemapHandler({ env, request: async (url, options) => {
    reads += 1
    assert.equal(url.searchParams.get('published'), 'eq.true')
    assert.equal(url.searchParams.get('select'), 'id,published,cover_url')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.deepEqual(options.headers, { apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY })
    return Response.json(rows)
  } })
  const get = response()
  await handle({ method: 'GET' }, get)
  assert.equal(get.code, 200)
  assert.equal(get.headers['Content-Type'], 'application/xml; charset=utf-8')
  assert.ok(get.body.includes(publishedId))
  const head = response()
  await handle({ method: 'HEAD' }, head)
  assert.equal(head.code, 200)
  assert.equal(head.body, undefined)
  const post = response()
  await handle({ method: 'POST' }, post)
  assert.equal(post.code, 405)
  assert.equal(reads, 2)
})

test('sitemap outages return a retryable response; secret credentials are rejected', async () => {
  const handle = sitemapHandler({ env, request: async () => new Response('down', { status: 500 }) })
  const outage = response()
  await handle({ method: 'GET' }, outage)
  assert.equal(outage.code, 503)
  assert.equal(outage.headers['Cache-Control'], 'no-store')
  let read = false
  const wrongKey = sitemapHandler({ env: { ...env, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_wrong' },
    request: async () => { read = true; return Response.json([]) } })
  const rejected = response()
  await wrongKey({ method: 'GET' }, rejected)
  assert.equal(rejected.code, 503)
  assert.equal(read, false)
})

test('only published, unsigned public raster covers enter the image sitemap', () => {
  const prefix = env.VITE_SUPABASE_URL + '/storage/v1/object/public/arnite-blog-covers/v1/'
  const accepted = { id:publishedId, published:true, cover_url:prefix + 'approved-cover.webp' }
  const rejected = [
    { id:draftId, published:false, cover_url:prefix + 'private-article.webp' },
    { id:'d853777b-43f5-4fe7-ac2d-49899908b128', published:true, cover_url:'https://untrusted.example/copy.webp' },
    { id:'d601356d-43f5-4fe7-ac2d-49899908b129', published:true, cover_url:prefix + 'signed.webp?token=not-public' },
    { id:'d601356d-43f5-4fe7-ac2d-49899908b130', published:true, cover_url:prefix + 'not-raster.svg' },
  ]
  const xml = sitemapDocument([accepted, accepted, ...rejected], env.VITE_SUPABASE_URL)
  assert.match(xml, /xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1"/)
  assert.ok(xml.includes('<image:image><image:loc>' + 'https://www.arnite.me/media/blog/' + publishedId + '/approved-cover.webp' + '</image:loc></image:image>'))
  assert.equal(xml.match(/<image:image>/g).length, 1)
  assert.doesNotMatch(xml, /private-article|untrusted|not-public|not-raster/)
  assert.doesNotMatch(xml, new RegExp(draftId, 'u'))
})

test('video discovery metadata is attached to its own canonical watch page', () => {
  const xml = sitemapDocument([])
  assert.match(xml, /xmlns:video="http:\/\/www\.google\.com\/schemas\/sitemap-video\/1\.1"/)
  assert.match(xml, /<url><loc>https:\/\/www\.arnite\.me\/videos\/shopx-trp\.html<\/loc><video:video>/)
  assert.match(xml, /<video:duration>35<\/video:duration>/)
  assert.equal(xml.match(/<video:video>/g).length,1)
  assert.match(xml, /<loc>https:\/\/www\.arnite\.me\/guides\/shopx-offline-checkout\.html<\/loc>/)
  assert.doesNotMatch(xml, /<video:publication_date>/)
})
