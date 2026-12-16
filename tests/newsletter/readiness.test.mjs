import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNewsletterHandler } from '../../server/newsletter/handler.js'
import { senderStatus } from '../../server/newsletter/readiness.mjs'

const env = { RESEND_API_KEY: 'fake', ARNITE_MAIL_FROM: 'Studio <news@Updates.example.test>' }

test('provider probe uses only a bounded GET and returns the exact sender status', async () => {
  const state = await senderStatus(env, async (url, options) => {
    assert.equal(url, 'https://api.resend.com/domains')
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    assert.equal(options.headers.Authorization, 'Bearer fake')
    return Response.json({ data: [{ name: 'unrelated.test', status: 'failed' }, { name: 'updates.example.test', status: 'verified' }] })
  })
  assert.equal(state, 'verified')
  assert.equal(await senderStatus(env, async () => Response.json({data:[{name:'example.test', status:'verified'}]})), 'missing_domain')
})

test('provider failures cannot leak credentials, addresses or response bodies', async () => {
  assert.equal(await senderStatus({}), 'missing_key')
  for (const [code, expected] of [[403,'restricted'],[401,'rejected'],[429,'limited'],[500,'unavailable']]) {
    assert.equal(await senderStatus(env, async () => new Response('sensitive', {status:code})), expected)
  }
  for (const [status, expected] of [[401,'send_only'],[403,'inactive']]) {
    assert.equal(await senderStatus(env, async () => Response.json({name:'restricted_api_key'},{status})), expected)
  }
  assert.equal(await senderStatus(env, async () => { throw new Error('secret') }), 'unavailable')
})
test('anonymous users cannot query provider status and production keys stay on the configured backend', async () => {
  const opts = { ...env, NODE_ENV:'production', VITE_SUPABASE_URL:'https://test.supabase.co',
    SUPABASE_SECRET_KEY:'fixture', VITE_SUPABASE_PUBLISHABLE_KEY:'fixture', ARNITE_NEWSLETTER_TOKEN_KEY:'a'.repeat(64) }
  let requests = 0
  const check = config => createNewsletterHandler({env:config, fetcher:async () => { requests++; throw new Error() }})(
    new Request('https://www.arnite.me/api/newsletter',{ method:'POST', headers:{ origin:'https://www.arnite.me', 'Content-Type':'application/json' },
      body:JSON.stringify({action:'check-provider'}) }))
  assert.equal((await check(opts)).status,403)
  assert.equal((await check({...opts, VITE_SUPABASE_URL:'https://example.test'})).status,503)
  assert.equal(requests,0)
})
