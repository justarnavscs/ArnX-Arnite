import { test } from 'node:test'
import assert from 'node:assert/strict'
import { articleHandler } from '../../api/articles.mjs'

const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const env = { VITE_SUPABASE_URL:'https://example.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture' }
const shell = async () => '<html><head><title>Blog</title><script integrity="sha384-test"></script></head><body><div id="root"></div></body></html>'
const post = { id, published:true, created_at:'2026-12-01T10:10:00Z', title:'Updates </script><script>unsafe()</script> $&', summary:'" > <b>hello & stuff</b>', body_html:'<p>Readable &amp; escaped</p><img src="bad" onerror="bad()">' }
async function run(path, rows, method = 'GET', config = env) {
  const out = { headers:{} }
  const request = async (url, opts) => {
    out.url = url
    out.opts = opts
    return Response.json(rows)
  }
  await articleHandler({ env:config, shell, request })({ url:path, method }, {
    setHeader(k,v) { out.headers[k] = v }, status(n) { out.status = n; return this },
    end() {}, send(html) { out.html = html },
  })
  return out
}

test('article metadata and plain text are safe without JavaScript', async () => {
  const result = await run('/blog/' + id, [post])
  assert.equal(result.status, 200)
  assert.equal(result.opts.redirect, 'error')
  assert.deepEqual(result.opts.headers, { apikey:env.VITE_SUPABASE_PUBLISHABLE_KEY })
  assert.equal(result.url.searchParams.get('id'), 'eq.' + id)
  assert.equal(result.url.searchParams.get('published'), 'eq.true')
  assert.ok(result.html.includes('rel="canonical" href="https://www.arnite.me/blog/' + id + '"'))
  assert.match(result.html, /Readable &amp; escaped/)
  assert.doesNotMatch(result.html, /<img|<script>unsafe|<b>/)
  assert.match(result.html, /integrity="sha384-test"/)
  const schema = JSON.parse(result.html.split('application/ld+json">')[1].split('</script>')[0])
  assert.equal(schema.headline,post.title)
  assert.equal(schema['@type'],'BlogPosting')
  assert.match(result.headers['Cache-Control'], /no-store/)
  assert.equal(result.headers['X-Arnite-Public-Reading'], 'v1')
  assert.match(result.html, /<!--arnite-public-reading:v1--><main id="public-reading"/)
})

test('index lists public articles and rejects private or invalid details', async () => {
  const hidden = { ...post, title:'draft-private', published:false }
  const result = await run('/blog', [post, hidden])
  assert.ok(result.html.includes('href="/blog/' + id + '"'))
  assert.doesNotMatch(result.html, /draft-private/)
  assert.doesNotMatch(result.url.searchParams.get('select'), /body_html/)
  assert.equal((await run('/blog/' + id,[hidden])).status,404)
  assert.equal((await run('/blog/' + id,[])).status,404)
  assert.equal((await run('/blog/invalid', [post])).url,undefined)
  assert.equal((await run('/blog', [post], 'POST')).status,405)
  assert.equal((await run('/blog', [post], 'HEAD')).html,undefined)
  const bad = await run('/blog', [post], 'GET', { ...env, VITE_SUPABASE_PUBLISHABLE_KEY:'sb_secret_fixture' })
  assert.equal(bad.status,503)
  assert.equal(bad.headers['X-Arnite-Public-Reading'],undefined)
  assert.equal(bad.url,undefined)
})

test('published article exposes editorial image and alt text to no-JS readers and previews', async () => {
  const storage = env.VITE_SUPABASE_URL + '/storage/v1/object/public/arnite-blog-covers/v1/half-tone.webp'
  const cover = 'https://www.arnite.me/media/blog/' + id + '/half-tone.webp'
  const result = await run('/blog/' + id, [{ ...post, cover_url:storage, cover_alt:'Line art & "light"' }])
  assert.match(result.url.searchParams.get('select'), /cover_url,cover_alt/)
  assert.ok(result.html.includes('<img src="' + cover + '" alt="Line art &amp; &quot;light&quot;"'))
  assert.ok(result.html.includes('property="og:image" content="' + cover + '"'))
  assert.match(result.html, /content="summary_large_image"/)
  const schema = JSON.parse(result.html.split('application/ld+json">')[1].split('</script>')[0])
  assert.deepEqual(schema.image, [cover])
})

test('unsupported, signed, and cross-origin cover URLs stay out of no-JS markup', async () => {
  const prefix = env.VITE_SUPABASE_URL + '/storage/v1/object/public/arnite-blog-covers/v1/'
  for (const cover_url of [prefix + 'bad.svg', prefix + 'bad.webp?token=secret',
    'https://outside.example/bad.webp', prefix + '../bad.webp',
    prefix + 'bad.webp#payload', prefix + 'bad.webp" onclick="bad()']) {
    const result = await run('/blog/' + id, [{ ...post, cover_url, cover_alt:'hidden image' }])
    assert.doesNotMatch(result.html, /<img|hidden image|outside\.example|token=secret/)
    assert.match(result.html, /www\.arnite\.me\/logo\.png/)
  }
})

test('first visit during upstream failure has a static retry page with public navigation only', async () => {
  for (const request of [
    async () => Response.json([{ ...post, title:'must-not-leak' }], { status:503 }),
    async () => { throw new Error('upstream private diagnostic') },
    async () => new Response('{bad-json', { status:200 }),
  ]) {
    for (const path of ['/blog', '/blog/' + id]) {
      const out = { headers:{} }
      await articleHandler({ env, request, shell })({ url:path, method:'GET' }, {
        setHeader(k,v) { out.headers[k] = v }, status(n) { out.status = n; return this },
        end() {}, send(html) { out.html = html },
      })
      assert.equal(out.status,503)
      assert.equal(out.headers['Retry-After'],'60')
      assert.match(out.headers['Cache-Control'],/no-store/)
      assert.match(out.headers['Content-Security-Policy'],/script-src 'none'/)
      assert.equal(out.headers['X-Arnite-Public-Reading'],undefined)
      assert.match(out.html,/Blog temporarily unavailable/)
      assert.match(out.html,/href="\/books\.html"/)
      assert.match(out.html,/href="\/"/)
      assert.ok(out.html.includes('href="' + path + '">Try again'))
      assert.doesNotMatch(out.html,/<script|<form|id="root"|must-not-leak|upstream private diagnostic|arnite-public-reading|sb_publishable_fixture/)
    }
  }
  const missing = await run('/blog/' + id, [])
  assert.equal(missing.status,404)
  assert.equal(missing.headers['X-Robots-Tag'],'noindex')
  assert.doesNotMatch(missing.html,/Blog temporarily unavailable/)
})
test('missing shell also degrades safely; HEAD does not send a response body', async () => {
  const out={headers:{}}
  const response={setHeader(k,v) { out.headers[k]=v },status(n) { out.status=n;return this },
    end(){out.ended=true},send(html){out.html=html}}
  await articleHandler({ env, shell:async()=>{throw new Error('shell missing')}, request:async()=>{throw new Error('unexpected request')} })({url:'/blog',method:'HEAD'},response)
  assert.equal(out.status,503)
  assert.equal(out.ended,true)
  assert.equal(out.html,undefined)
  assert.equal(out.headers['X-Arnite-Public-Reading'],undefined)
})
