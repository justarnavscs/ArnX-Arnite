import { readFile } from 'node:fs/promises'
import { createECDH } from 'node:crypto'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateVAPIDKeys } from 'web-push'
import { composePayload, loadSettings, safeEndpoint, safeSubscription, sendBatch, sendPush } from '../../server/browser-push.mjs'
import { createConfiguredPushHandler, pushHandler } from '../../api/push.mjs'

const origin = 'https://www.arnite.me'
const keys = generateVAPIDKeys()
const settings = loadSettings({ ARNITE_PUSH_ORIGIN: origin, ARNITE_PUSH_PUBLIC_KEY: keys.publicKey, ARNITE_PUSH_PRIVATE_KEY: keys.privateKey })
const receiver = createECDH('prime256v1')
receiver.generateKeys()
const row = { endpoint: 'https://fcm.googleapis.com/fcm/send/FixtureToken-123456789', p256dh: receiver.getPublicKey().toString('base64url'), auth_secret: Buffer.alloc(16, 7).toString('base64url') }
const who = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const note = { title: 'Arnite notes', body: 'Fixture body', path: '/' }

test('push destinations admit only exact HTTPS provider endpoints and well-formed browser keys', () => {
  assert.equal(settings.vapid.publicKey, keys.publicKey)
  assert.equal(safeEndpoint(row.endpoint), row.endpoint)
  const firefox = 'https://updates.push.services.mozilla.com/wpush/v2/FixtureToken-123456789'
  const apple = 'https://web.push.apple.com/FixtureToken-123456789'
  assert.equal(safeEndpoint(firefox), firefox)
  assert.equal(safeEndpoint(apple), apple)
  for (const input of [
    'https://unrelated.test/fcm/send/FixtureToken-123456789',
    'http://fcm.googleapis.com/fcm/send/FixtureToken-123456789',
    'https://fcm.googleapis.com.unrelated.test/fcm/send/FixtureToken-123456789',
    'https://fcm.googleapis.com:443/fcm/send/FixtureToken-123456789',
    'https://fcm.googleapis.com/fcm/send/FixtureToken-123456789?another=1',
    'https://fcm.googleapis.com/another/path/FixtureToken-123456789',
  ]) assert.equal(safeEndpoint(input), null)
  assert.equal(safeSubscription({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth_secret } })?.endpoint, row.endpoint)
  assert.equal(safeSubscription({ endpoint: row.endpoint, keys: { p256dh: 'wrong', auth: row.auth_secret } }), null)
  assert.equal(loadSettings({ ARNITE_PUSH_ORIGIN: origin }).vapid, undefined)
})

test('real VAPID encryption sends a bounded opaque payload with no redirects, via recording transport', async () => {
  const result = await sendPush(row, note, settings.vapid, async (endpoint, options) => {
    assert.equal(endpoint, row.endpoint)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.method, 'POST')
    assert.equal(typeof options.signal.aborted, 'boolean')
    const headers = new Headers(options.headers)
    assert.match(headers.get('authorization'), /^vapid /i)
    assert.equal(headers.get('content-encoding'), 'aes128gcm')
    assert.equal(Buffer.from(options.body).includes(Buffer.from(note.body)), false)
    return new Response(null, { status: 201 })
  })
  assert.equal(result, 'accepted')
  assert.equal(await sendPush(row, note, settings.vapid, async () => new Response(null, { status: 302 })), 'failed')
  assert.equal(await sendPush(row, note, settings.vapid, async () => new Response(null, { status: 410 })), 'expired')
  assert.equal(await sendPush({ ...row, endpoint: 'https://unrelated.test/fcm/send/FixtureToken-123456789' }, note, settings.vapid, () => {
    assert.fail('unsupported endpoint must never be called')
  }), 'failed')
})

test('owner-only API sends only a verified article or a same-origin studio update', async () => {
  const records = []
  const backend = {
    auth: { getUser: async () => ({ data: { user: { id: who } } }) },
    from: () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { role: 'owner' } }) }),
    rpc: async (name, args) => {
      records.push([name, args])
      if (name === 'arnite_record_push_activity') throw new Error('Fixture: optional log RPC not yet available')
      return { data: [row] }
    },
  }
  const send = pushHandler({ backend, settings, delivery: async (_recipient, payload) => {
    assert.deepEqual(payload, note)
    return 'accepted'
  } })
  const post = { id: who, title: 'Public article', summary: 'Public summary', published: true }
  assert.deepEqual(composePayload({ kind: 'post', postId: who }, post), { title: post.title, body: post.summary, path: '/blog/' + who })
  assert.equal(composePayload({ kind: 'post', postId: who }, { ...post, published: false }), null)
  const call = async ({ headers, data, method = 'POST' }) => {
    let code, value
    await send({ method, headers, body: data }, { setHeader() {}, status(status) { code = status; return this }, json(body) { value = body } })
    return { code, value }
  }
  const headers = { origin, 'content-type': 'application/json', authorization: 'Bearer test-token',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
  const data = { action: 'broadcast', requestId: who, kind: 'update', title: note.title, body: note.body, path: 'https://unrelated.test/' }
  assert.equal((await call({ headers: { ...headers, origin: 'https://unrelated.test' }, data })).code, 403)
  assert.equal((await call({ headers: { ...headers, origin: undefined }, data })).code, 403)
  for (const site of ['same-site', 'cross-site', 'none']) {
    assert.equal((await call({ headers: { ...headers, 'sec-fetch-site': site }, data })).code, 403)
  }
  assert.equal((await call({ headers: { ...headers, 'sec-fetch-mode': 'navigate' }, data })).code, 403)
  assert.equal((await call({ headers: { ...headers, authorization: '' }, data })).code, 401)
  assert.equal((await call({ headers, data: { ...data, kind: 'post', postId: who } })).code, 400)
  const res = await call({ headers, data })
  assert.equal(res.code, 200)
  assert.equal(res.value.accepted, 1)
  assert.deepEqual(records, [
    ['arnite_claim_push_broadcast', { actor: who, request_id: who }],
    ['arnite_record_push_activity', { actor: who, request_id: who, attempted_count: 1,
      accepted_count: 1, expired_count: 0, failed_count: 0, cleanup_count: 0 }],
  ])
  backend.rpc = async () => ({error:{code:'PT429'}})
  const blocked = await call({ headers, data })
  assert.equal(blocked.code, 429)
  assert.equal(blocked.value.cooldown, true)
  backend.from = () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { role: 'admin' } }) })
  assert.equal((await call({ headers, data })).code, 403)
  assert.equal(records.length, 2)
  const results = await sendBatch([row, { ...row, auth_secret: 'expired' }], note, settings.vapid, async (r) => {
    assert.equal(r.auth_secret, 'expired')
  }, async (r) => r.auth_secret === 'expired' ? 'expired' : 'failed')
  assert.deepEqual(results, { attempted: 2, accepted: 0, failed: 1, expired: 1, cleanupFailures: 0 })
})

test('shared service worker shows valid alerts and cannot open external links', async () => {
  const listeners = {}
  const shown = []
  const opened = []
  const source = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8')
  vm.runInNewContext(source, { URL, self: { location: { origin },
    registration: { showNotification: async (title, data) => { shown.push([title, data]) } },
    clients: { matchAll: async () => [], openWindow: async (target) => { opened.push(target) } },
    addEventListener: (name, handler) => { listeners[name] = handler },
  } })
  const path = '/blog/' + who
  const pending = []
  listeners.push({ data: { json: () => ({ ...note, path }) }, waitUntil: (task) => pending.push(task) })
  listeners.push({ data: { json: () => ({ ...note, path: '//unrelated.test/' }) }, waitUntil: () => assert.fail() })
  await Promise.all(pending)
  assert.equal(shown[0][0], note.title)
  assert.equal(shown[0][1].data.path, path)
  let click
  listeners.notificationclick({ notification: { data: { path }, close() {} }, waitUntil: (task) => { click = task } })
  await click
  listeners.notificationclick({ notification: { data: { path: 'https://unrelated.test/' }, close() {} }, waitUntil: () => assert.fail() })
  assert.deepEqual(opened, [origin + path])
})

test('the actual push API starts disabled and refuses sends with no credentials', async () => {
  const handler = createConfiguredPushHandler({})
  const call = async (method) => {
    let code, value
    const headers = {}
    await handler({ method, headers: { origin, 'content-type': 'application/json' },
      body: { action: 'broadcast', requestId: who, kind: 'update', title: note.title, body: note.body } }, {
      setHeader(name, value) { headers[name] = value },
      status(status) { code = status; return this },
      json(body) { value = body },
    })
    assert.match(headers['Cache-Control'], /no-store/)
    return { code, value }
  }
  assert.deepEqual(await call('GET'), { code: 200, value: { enabled: false, manageable: false, publicKey: null } })
  let health
  await handler({ method: 'GET', query: { view: 'health' } }, {
    setHeader() {}, status() { return this }, json(data) { health = data },
  })
  assert.deepEqual(health, { enabled: false })
  assert.equal((await call('POST')).code, 503)
})

test('push can reuse the shared server key while keeping VAPID disabled until configured', async () => {
  const shared = { VITE_SUPABASE_URL: 'https://fixtureproject.supabase.co',
    SUPABASE_SECRET_KEY: 'fixture-not-a-real-server-key', ARNITE_PUSH_ORIGIN: origin }
  const settingsOnly = async (env) => {
    let result
    await createConfiguredPushHandler(env)({ method: 'GET', headers: {} }, {
      setHeader() {}, status() { return this }, json(body) { result = body },
    })
    return result
  }
  assert.deepEqual(await settingsOnly(shared), { enabled: false, manageable: true, publicKey: null })
  const configured = { ...shared, ARNITE_PUSH_PUBLIC_KEY: keys.publicKey, ARNITE_PUSH_PRIVATE_KEY: keys.privateKey }
  assert.deepEqual(await settingsOnly(configured), { enabled: true, manageable: true, publicKey: keys.publicKey })
  const overridden = { ...configured, ARNITE_PUSH_SUPABASE_URL: 'https://stagingproject.supabase.co',
    ARNITE_PUSH_SUPABASE_SERVICE_KEY: 'fixture-staging-override' }
  assert.equal((await settingsOnly(overridden)).enabled, true)
})
