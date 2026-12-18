import assert from 'node:assert/strict'
import test from 'node:test'
import { blogCoverHandler } from '../../api/blog-cover.mjs'

const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const file = 'half-tone.webp'
const storageOrigin = 'https://example.supabase.co'
const cover = storageOrigin + '/storage/v1/object/public/arnite-blog-covers/v1/' + file
const route = '/media/blog/' + id + '/' + file
const env = { VITE_SUPABASE_URL:storageOrigin, VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture' }
const row = { id, cover_url:cover, published:true }
const raster = Buffer.from('RIFF....WEBP')
const fakeAsset = () => new Response(raster, { headers:{ 'content-type':'image/webp', 'x-robots-tag':'none' } })

async function run({ url = route, query = {}, method = 'GET', post = row, asset = fakeAsset, config = env } = {}) {
  const result = { headers:{}, reads:[] }
  const request = async (requestUrl, opts) => {
    result.reads.push({ url:String(requestUrl), opts })
    return result.reads.length === 1 ? Response.json(post ? [post] : []) : asset()
  }
  await blogCoverHandler({ env:config, request })({ url, method, query }, {
    setHeader(k,v) { result.headers[k] = v }, status(n) { result.status = n; return this },
    end() {}, send(body) { result.body = body },
  })
  return result
}

test('published cover uses an exact public lookup and serves same-origin raster without storage robot rules', async () => {
  const result = await run()
  const [lookup, image] = result.reads
  const rest = new URL(lookup.url)
  assert.equal(rest.origin, storageOrigin)
  assert.equal(rest.searchParams.get('id'), 'eq.' + id)
  assert.equal(rest.searchParams.get('published'), 'eq.true')
  assert.deepEqual(lookup.opts.headers, { apikey:env.VITE_SUPABASE_PUBLISHABLE_KEY })
  assert.equal(image.url, cover)
  assert.equal(image.opts.headers, undefined)
  assert.equal(image.opts.redirect, 'error')
  assert.equal(image.opts.credentials, 'omit')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, raster)
  assert.equal(result.headers['Content-Type'], 'image/webp')
  assert.equal(result.headers['X-Robots-Tag'], undefined)
  assert.equal(result.headers['X-Content-Type-Options'], 'nosniff')
  assert.equal((await run({ method:'HEAD' })).body, undefined)
  assert.equal((await run({ url:'/api/blog-cover', query:{ id, file } })).status, 200)
})

test('drafts, mismatched and missing files never load storage', async () => {
  for (const post of [null, { ...row, published:false }, { ...row, id:'other' },
    { ...row, cover_url:cover + '?token=private' }, { ...row, cover_url:'https://untrusted.example/' + file }]) {
    const result = await run({ post })
    assert.equal(result.status, 404)
    assert.equal(result.reads.length, 1)
    assert.equal(result.headers['Cache-Control'], 'no-store')
  }
  assert.equal((await run({ url:route.replace(file,'another.webp') })).reads.length,1)
  assert.equal((await run({ url:route.replace(file,'another.svg') })).reads.length,0)
  assert.equal((await run({ method:'POST' })).status,405)
})

test('missing media, invalid bytes, redirects, oversized responses and secret credentials fail closed', async () => {
  assert.equal((await run({ asset:() => new Response(null,{ status:404 }) })).status,404)
  for (const asset of [
    () => Response.redirect(storageOrigin + '/somewhere-else'),
    () => new Response('not an image',{ headers:{ 'content-type':'image/webp' } }),
    () => new Response(new Uint8Array(2 * 1024 * 1024 + 1),{ headers:{ 'content-type':'image/webp' } }),
    () => new Response(raster,{ headers:{ 'content-type':'text/html' } }),
  ]) {
    const rejected = await run({ asset })
    assert.equal(rejected.status,503)
    assert.equal(rejected.headers['Cache-Control'],'no-store')
    assert.equal(rejected.body,undefined)
  }
  assert.equal((await run({ config:{ ...env, VITE_SUPABASE_PUBLISHABLE_KEY:'sb_secret_mock' } })).reads.length,0)
})
