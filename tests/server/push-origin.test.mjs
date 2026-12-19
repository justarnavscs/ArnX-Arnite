import test from 'node:test'
import assert from 'node:assert/strict'
import { ARNITE_ORIGIN, configuredBrowserOrigin, isWebsiteJsonRequest } from '../../server/browser-origin.mjs'
import { createConfiguredPushHandler, pushHandler } from '../../api/push.mjs'
import { createNewsletterHandler } from '../../server/newsletter/handler.js'

const browser = {
  origin: ARNITE_ORIGIN, 'content-type': 'application/json; charset=utf-8',
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
}

test('production is canonical; preview and local test allow only explicitly configured origins', () => {
  const p = { VERCEL_ENV: 'production', NODE_ENV: 'test' }
  assert.equal(configuredBrowserOrigin(ARNITE_ORIGIN + '/', p), ARNITE_ORIGIN)
  for (const origin of ['', 'https://arnite.me', 'http://www.arnite.me', ARNITE_ORIGIN + '/x',
    ARNITE_ORIGIN + '?test=1', ARNITE_ORIGIN + ':443', 'https://www.arnite.me.attacker.example',
    'https://account@www.arnite.me', 'http://127.0.0.1:4173']) {
    assert.equal(configuredBrowserOrigin(origin, p), '', origin)
  }
  assert.equal(configuredBrowserOrigin('https://unrelated.example.test', {}), '')
  const preview = {
    VERCEL_ENV: 'preview', NODE_ENV: 'production',
    VERCEL_URL: 'arnite-version.vercel.app', VERCEL_BRANCH_URL: 'arnite-branch.vercel.app',
  }
  for (const host of [preview.VERCEL_URL, preview.VERCEL_BRANCH_URL]) {
    assert.equal(configuredBrowserOrigin('https://' + host, preview), 'https://' + host)
  }
  assert.equal(configuredBrowserOrigin(ARNITE_ORIGIN, preview), '')
  assert.equal(configuredBrowserOrigin('https://unrelated.vercel.app', preview), '')
  assert.equal(configuredBrowserOrigin('https://fixture.example.test', { NODE_ENV: 'test' }), 'https://fixture.example.test')
  assert.equal(configuredBrowserOrigin('http://127.0.0.1:4173', { NODE_ENV: 'test' }), 'http://127.0.0.1:4173')
  assert.equal(configuredBrowserOrigin('http://unrelated.example.test', { NODE_ENV: 'development' }), '')
})

test('Node and Fetch headers enforce exact Origin, JSON, and consistent Fetch Metadata', () => {
  assert.equal(isWebsiteJsonRequest(browser, ARNITE_ORIGIN), true)
  assert.equal(isWebsiteJsonRequest(new Headers(browser), ARNITE_ORIGIN), true)
  assert.equal(isWebsiteJsonRequest(new Headers({ origin: ARNITE_ORIGIN, 'content-type': 'application/json' }), ARNITE_ORIGIN), true)
  for (const patch of [
    { origin: undefined }, { origin: ['https://www.arnite.me'] }, { origin: 'null' },
    { origin: ARNITE_ORIGIN + '/' }, { origin: ARNITE_ORIGIN + ', https://other.example.test' },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' },
    { 'sec-fetch-site': 'same-origin, cross-site' }, { 'sec-fetch-site': ['same-origin'] },
    { 'sec-fetch-mode': 'no-cors' }, { 'sec-fetch-mode': 'navigate' }, { 'sec-fetch-dest': 'document' },
    { 'sec-fetch-user': '?1' }, { 'content-type': 'application/x-www-form-urlencoded' },
    { 'content-type': 'application/json, text/plain' }, { 'content-type': ['application/json'] },
  ]) assert.equal(isWebsiteJsonRequest({ ...browser, ...patch }, ARNITE_ORIGIN), false, JSON.stringify(patch))
  assert.equal(isWebsiteJsonRequest(browser, ''), false)
})

async function nodeRequest(handler, method, headers = {}, query) {
  const result = { headers: {} }
  await handler({ method, headers, query, body: { action: 'status' } }, {
    setHeader(key, value) { result.headers[key.toLowerCase()] = value },
    status(status) { result.status = status; return this },
    json(body) { result.body = body },
  })
  return result
}

test('protected JSON routes deny foreign preflights; Origin never replaces bearer verification', async () => {
  let authLookups = 0
  const push = pushHandler({
    backend: { auth: { getUser: async () => { authLookups++; return { error: new Error('fixture denial') } } } },
    settings: { origin: ARNITE_ORIGIN },
  })
  let response = await nodeRequest(push, 'OPTIONS', { ...browser, origin: 'https://other.example.test' })
  assert.equal(response.status, 405)
  assert.equal(response.headers.allow, 'GET, POST')
  assert.equal(response.headers['access-control-allow-origin'], undefined)
  response = await nodeRequest(push, 'POST', { ...browser, 'sec-fetch-site': 'same-site', authorization: 'Bearer fake' })
  assert.equal(response.status, 403)
  assert.equal(authLookups, 0)
  response = await nodeRequest(push, 'POST', browser)
  assert.equal(response.status, 401)
  assert.equal(authLookups, 0)
  response = await nodeRequest(push, 'POST', { ...browser, authorization: 'Bearer fake' })
  assert.equal(response.status, 401)
  assert.equal(authLookups, 1)

  let backendRequests = 0
  const newsletter = createNewsletterHandler({
    env: {
      VERCEL_ENV: 'production', NODE_ENV: 'production', VITE_SUPABASE_URL: 'https://test.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'fixture', SUPABASE_SECRET_KEY: 'fixture',
      ARNITE_NEWSLETTER_TOKEN_KEY: 'a'.repeat(64), ARNITE_SITE_ORIGIN: ARNITE_ORIGIN,
    },
    fetcher: async () => { backendRequests++; throw new Error('unexpected fixture network') },
  })
  response = await newsletter(new Request(ARNITE_ORIGIN + '/api/newsletter', {
    method: 'OPTIONS', headers: { Origin: 'https://other.example.test', 'Access-Control-Request-Method': 'POST' },
  }))
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET, POST')
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  response = await newsletter(new Request(ARNITE_ORIGIN + '/api/newsletter', {
    method: 'POST', body: JSON.stringify({ action: 'campaigns' }), headers: browser,
  }))
  assert.equal(response.status, 403)
  assert.equal(backendRequests, 0)
  response = await newsletter(new Request(ARNITE_ORIGIN + '/api/newsletter', { headers: { Origin: 'https://other.example.test' } }))
  assert.deepEqual(await response.json(), { available: false })

  const productionPush = createConfiguredPushHandler({
    VERCEL_ENV: 'production', VITE_SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SECRET_KEY: 'fixture', ARNITE_PUSH_ORIGIN: 'https://elsewhere.example.test',
  })
  response = await nodeRequest(productionPush, 'GET')
  assert.equal(response.body.manageable, false)
})
