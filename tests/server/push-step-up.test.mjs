import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pushHandler } from '../../api/push.mjs'

const actor = '11111111-1111-4111-8111-111111111111'
const session = '22222222-2222-4222-8222-222222222222'
const requestId = '33333333-3333-4333-8333-333333333333'
const now = Math.floor(Date.now() / 1000)
const origin = 'https://www.arnite.me'
const valid = { sub: actor, role: 'authenticated', aud: 'authenticated', aal: 'aal2',
  session_id: session, amr: [{ method: 'totp', timestamp: now }] }

function fixture({ role = 'owner', stepUpEnabled = true } = {}) {
  let claims = valid
  let authError = false
  let nextClaimError = null
  const rpc = []
  let deliveries = 0
  const settings = { origin, vapid: { publicKey: 'fixture' } }
  const backend = {
    auth: {
      async getUser(token) {
        assert.equal(token,'signed-test-session')
        return { data: { user: { id: actor } } }
      },
      async getClaims(token) {
        assert.equal(token,'signed-test-session')
        return authError ? { error: new Error('fixture unavailable') } : { data: { claims } }
      },
    },
    from() {
      return { select() { return this }, eq() { return this }, async maybeSingle() { return { data: { role } } } }
    },
    async rpc(name, args) {
      rpc.push({ name, args })
      if (name === 'arnite_claim_verified_push_broadcast') {
        return nextClaimError ? { error: { code: nextClaimError } } : { data: [] }
      }
      assert.equal(name, 'arnite_record_push_activity')
      return { data: true }
    },
  }
  const handler = pushHandler({ backend, settings, stepUpEnabled, delivery: async () => { deliveries++ } })
  return {
    rpc,
    deliveries: () => deliveries,
    async request(changes = {}) {
      claims = { ...valid, ...changes.claims }
      authError = changes.authError === true
      nextClaimError = changes.claimError ?? null
      const req = { method: 'POST', headers: { origin, 'content-type': 'application/json',
        'sec-fetch-site': 'same-origin', authorization: 'Bearer signed-test-session' },
        body: { action: 'broadcast', kind: 'update', title: 'Fixture', body: 'Synthetic message', requestId } }
      const result = {}
      const res = { setHeader() {}, status(code) { result.status = code; return this },
        json(data) { result.data = data } }
      await handler(req, res)
      return result
    },
  }
}

test('push requires verified authenticator claims, never claims or delivers without them', async () => {
  const f = fixture()
  for (const claims of [{ aal: 'aal1' }, { amr: ['totp'] }, { amr: [{ method: 'otp', timestamp: now }] },
    { sub: session }, { session_id: undefined }, { client_id: 'third-party-client' },
    { is_anonymous: true }, { amr: [{ method: 'totp', timestamp: String(now) }] }]) {
    const outcome = await f.request({ claims })
    assert.equal(outcome.status, 428)
    assert.equal(outcome.data.stepUpRequired, true)
  }
  assert.equal((await f.request({ authError: true })).status, 503)
  assert.equal(f.rpc.length, 0)
  assert.equal(f.deliveries(), 0)
})

test('approved push path uses the guarded claim only; database denial is surfaced without fallback', async () => {
  const f = fixture()
  assert.equal((await f.request({ claimError: 'PT428' })).status, 428)
  assert.equal((await f.request({ claimError: 'PGRST202' })).status, 503)
  assert.equal((await f.request()).status, 200)
  assert.deepEqual(f.rpc.map(e => e.name), [ 'arnite_claim_verified_push_broadcast',
    'arnite_claim_verified_push_broadcast', 'arnite_claim_verified_push_broadcast', 'arnite_record_push_activity' ])
  assert.deepEqual(f.rpc[0].args, { actor, request_id: requestId, session_ref: session, verified_at_seconds: now })
  assert.equal(f.deliveries(), 0)
})

test('a notification editor can only use the guarded send path', async () => {
  const closed = fixture({ role: 'notification_editor', stepUpEnabled: false })
  assert.equal((await closed.request()).status, 403)
  assert.equal(closed.rpc.length, 0)
  const guarded = fixture({ role: 'notification_editor' })
  assert.equal((await guarded.request({ claims: { aal: 'aal1' } })).status, 428)
  assert.equal(guarded.rpc.length, 0)
  assert.equal((await guarded.request()).status, 200)
  assert.equal(guarded.rpc[0].name, 'arnite_claim_verified_push_broadcast')
})
