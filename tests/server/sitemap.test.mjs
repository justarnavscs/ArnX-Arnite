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
    assert.equal(url.searchParams.get('select'), 'id,published')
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
