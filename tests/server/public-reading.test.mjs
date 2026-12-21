import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const src = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf-8')
const origin = 'https://www.arnite.me'
const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const detail = '/blog/' + id

function article(path, text = 'Public article', options = {}) {
  const inner = '<!--arnite-public-reading:v1--><main id="public-reading"><p>' + text +
    '</p><img src="/some-cover.webp"></main><!--/arnite-public-reading:v1-->'
  const res = new Response('<html><script>unrelatedAuthShell()</script>' + inner + '</html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Arnite-Public-Reading': 'v1', ...options.headers } })
  Object.defineProperty(res, 'url', { value: origin + path })
  Object.defineProperty(res, 'redirected', { value: Boolean(options.redirected) })
  return res
}

function harness() {
  const maps = new Map()
  const listeners = new Map()
  let requests = 0
  let now = 8000000
  let forced
  runInNewContext(src.replace('/*__SHELL__*/ []', '["/","/favicon-48.png"]'), {
    Headers, Request, Response, URL, TextDecoder,
    Date: { now: () => now },
    fetch(request) {
      requests++
      return forced
        ? Promise.resolve().then(() => forced(request))
        : Promise.resolve(article(new URL(request.url).pathname))
    },
    self: { location: { origin }, addEventListener(name, fn) { listeners.set(name, fn) } },
    caches: { async open(name) {
      if (!maps.has(name)) maps.set(name, new Map())
      const entries = maps.get(name)
      const keyFor = key => typeof key === 'string' ? key : key.url
      return {
        async keys() { return Array.from(entries.keys()) },
        async delete(key) { return entries.delete(keyFor(key)) },
        async match(key) { return entries.get(keyFor(key))?.clone() },
        async put(key, response) { entries.set(keyFor(key), response.clone()) },
      }
    } },
  })
  return {
    readingCount: () => (Array.from(maps).find(([key]) => key.endsWith('public-reading-v1'))?.[1]?.size || 0),
    now: () => now,
    advance(next) { now += next },
    get requests() { return requests },
    set fetch(callback) { forced = callback },
    async request(path, options = {}) {
      const req = new Request(new URL(path, origin), { method: options.method, headers: options.headers })
      Object.defineProperty(req, 'mode', { value: options.mode || 'navigate' })
      let background, navigation
      listeners.get('fetch')({ request: req, waitUntil(promise) { background = promise }, respondWith(promise) { navigation = promise } })
      const response = await navigation
      await background
      return response
    },
    putShell(response) { maps.set('studio-arnx-__BUILD_ID__', new Map([['/', response]])) },
  }
}

test('live article navigation has no extra fetch; downstream outage serves an inert reading copy', async () => {
  const h = harness()
  assert.equal((await h.request(detail)).status, 200)
  assert.equal(h.requests, 1)
  assert.equal(h.readingCount(), 1)
  h.fetch = () => new Response('upstream error', { status: 503 })
  const fallback = await h.request(detail)
  const html = await fallback.text()
  assert.match(html, /recent read-only copy/)
  assert.match(html, /Public article/)
  assert.doesNotMatch(html, /<script|<img|unrelatedAuthShell/)
  assert.match(fallback.headers.get('content-security-policy'), /script-src 'none'/)
  assert.equal(h.requests, 2)
  h.fetch = () => { throw new TypeError('offline') }
  assert.match(await (await h.request(detail)).text(), /Public article/)
})

test('homepage fallback handles temporary server failure, not denial; sensitive routes stay untouched', async () => {
  const h = harness()
  h.putShell(new Response('cached shell'))
  h.fetch = () => new Response('upstream error', { status: 503 })
  assert.equal(await (await h.request('/')).text(), 'cached shell')
  h.fetch = () => new Response('denied', { status: 403 })
  assert.equal((await h.request('/')).status, 403)
  assert.equal(await h.request('/account'), undefined)
  assert.equal(await h.request('/signin'), undefined)
  assert.equal(await h.request('/editor'), undefined)
  assert.equal(await h.request('/api/articles?id=' + id), undefined)
  assert.equal(await h.request(detail + '?preview=true'), undefined)
  assert.equal(await h.request(detail, { headers: { Authorization: 'Bearer synthetic' } }), undefined)
  assert.equal(await h.request(detail, { method: 'POST' }), undefined)
  assert.equal(await h.request(detail, { mode: 'cors' }), undefined)
  assert.equal(await h.request('https://other.test' + detail), undefined)
  assert.equal(h.requests, 2)
})

test('404 invalidates an earlier snapshot; expired or never visited public URLs are not restored', async () => {
  const h = harness()
  await h.request(detail)
  h.fetch = () => new Response('gone', { status: 404 })
  assert.equal((await h.request(detail)).status, 404)
  h.fetch = () => new Response('upstream error', { status: 503 })
  assert.equal((await h.request(detail)).status, 503)
  assert.equal((await h.request('/blog')).status, 503)
  h.fetch = undefined
  await h.request(detail)
  h.advance(15 * 60 * 1000)
  h.fetch = () => new Response('upstream error', { status: 503 })
  assert.equal((await h.request(detail)).status, 503)
})

test('unmarked, redirected and oversized HTML is not saved', async () => {
  const h = harness()
  h.fetch = () => article(detail, 'private-like page', { headers: { 'X-Arnite-Public-Reading': '' } })
  await h.request(detail)
  assert.equal(h.readingCount(), 0)
  h.fetch = () => article(detail, 'redirected page', { redirected: true })
  await h.request(detail)
  assert.equal(h.readingCount(), 0)
  h.fetch = () => article(detail, 'a'.repeat(256 * 1024))
  await h.request(detail)
  assert.equal(h.readingCount(), 0)
})

test('recent reading entries are bounded and old copies are evicted first', async () => {
  const h = harness()
  await h.request('/blog')
  for (let i = 0; i < 12; i++) {
    h.advance(1000)
    await h.request(detail.slice(0, -3) + String(i).padStart(3, '0'))
  }
  assert.equal(h.readingCount(), 12)
  h.fetch = () => new Response('upstream error', { status: 503 })
  assert.equal((await h.request('/blog')).status, 503)
  assert.match(await (await h.request(detail.slice(0, -3) + '011')).text(), /recent read-only copy/)
})

test('an older in-flight public response cannot restore a newer 404', async () => {
  const h = harness()
  let finishOld
  const old = new Promise(resolve => { finishOld = resolve })
  h.fetch = () => old
  const inFlight = h.request(detail)
  // Allow the network hook to capture the slow response before switching it.
  await Promise.resolve()
  h.fetch = () => new Response('gone', { status: 404 })
  assert.equal((await h.request(detail)).status, 404)
  finishOld(article(detail, 'old publication'))
  assert.equal((await inFlight).status, 200)
  assert.equal(h.readingCount(), 0)
})
