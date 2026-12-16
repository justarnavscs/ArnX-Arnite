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
  assert.equal(bad.url,undefined)
})
