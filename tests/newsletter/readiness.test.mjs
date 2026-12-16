import { test } from 'node:test'
import assert from 'node:assert/strict'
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
  assert.equal(await senderStatus(env, async () => { throw new Error('secret') }), 'unavailable')
})
