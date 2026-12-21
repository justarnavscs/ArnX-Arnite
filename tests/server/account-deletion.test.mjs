import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { createDeletionHandler } from '../../server/account-deletion.mjs'

const origin = 'https://www.arnite.me'
const actor = '00000000-0000-4000-8000-000000000001'
const session = '10000000-0000-4000-8000-000000000001'
const secondSession = '10000000-0000-4000-8000-000000000002'
const stranger = '00000000-0000-4000-8000-000000000002'
const strangerSession = '10000000-0000-4000-8000-000000000003'
const rollout = new URL('../../docs/rollouts/', import.meta.url)

function asResponse(res) {
  return {
    status(code) { res.statusCode = code; return this },
    setHeader(key, value) { res.setHeader(key, value) },
    json(value) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) },
  }
}

async function testServer(handler) {
  const node = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    req.body = body
    await handler(req, asResponse(res))
  })
  await new Promise((resolve, reject) => { node.on('error', reject); node.listen(0, '127.0.0.1', resolve) })
  return {
    url: 'http://127.0.0.1:' + node.address().port,
    close: () => new Promise(resolve => { node.close(resolve); node.closeAllConnections() }),
  }
}

async function fixtures(db) {
  for (const name of ['account-deletion-fixture.sql', 'account-deletion-cooldown.sql',
    'account-deletion-transaction.sql', 'account-deletion-intents.sql']) {
    await db.exec(await readFile(new URL(name, rollout), 'utf8'))
  }
  await db.query("select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'arnite_deleted_account_cooldown_hmac')")
  await db.exec('update arnite_private.deleted_account_cooldown_config set enforcing=true,self_deletion_enabled=true')
  await db.query(
    'insert into auth.users (id,email,email_confirmed_at) values ($1,$2,now()),($3,$4,now())',
    [actor, 'alice@example.test', stranger, 'bob@example.test'],
  )
  await db.query("insert into public.arnite_profiles values ($1,'commenter'),($2,'viewer')", [actor,stranger])
  await db.query('insert into auth.sessions (id,user_id) values ($1,$2),($3,$2),($4,$5)', [session,actor,secondSession,strangerSession,stranger])
}

test('unconfigured route is inert over HTTP', async t => {
  const http = await testServer(createDeletionHandler())
  t.after(http.close)
  assert.deepEqual(await (await fetch(http.url)).json(), { enabled: false })
  assert.equal((await fetch(http.url, { method: 'POST' })).status, 503)
  assert.equal((await fetch(http.url, { method: 'OPTIONS' })).status, 405)
})

test('same-origin deletion flow enforces durable attempts, binding, single-use and finality', async t => {
  const db = new PGlite({ extensions: { pgcrypto } })
  t.after(() => db.close())
  await fixtures(db)
  let admitted = true
  let providerChecks = 0
  let providerChallenges = 0
  let mode = 'normal'
  const sessions = new Map([
    ['valid.main', { actor, session }],
    ['valid.other', { actor, session: secondSession }],
    ['valid.stranger', { actor: stranger, session: strangerSession }],
  ])
  const http = await testServer(createDeletionHandler({
    origin,
    backend: {
      admit: async () => admitted,
      authenticate: async token => sessions.get(token),
      intent: async (operation, p) => (await db.query(
        'select public.arnite_deletion_intent($1,$2,$3,$4,$5,$6) as metadata',
        [operation, p.actor, p.session, p.intentId ?? null, p.challengeId ?? null, p.lease ?? null],
      )).rows[0].metadata,
      challenge: async p => { providerChallenges++; return { actor: p.actor, session: p.session, challengeId: 'synthetic_' + providerChallenges } },
      verify: async p => {
        providerChecks++
        if (mode === 'ambiguous') throw new Error('synthetic network error')
        if (mode === 'wrong-session') return { verified: true, actor: p.actor, session: secondSession, challengeId: p.challengeId }
        if (p.code !== '123456') return { verified: false, status: 'invalid_code' }
        return { verified: true, actor: p.actor, session: p.session, challengeId: p.challengeId }
      },
      finalize: async p => (await db.query(
        'select public.arnite_finalize_self_deletion($1,$2,$3) as deleted', [p.actor,p.session,p.proofId],
      )).rows[0].deleted,
    },
  }))
  t.after(http.close)
  const call = async (input, token = 'valid.main', extra = {}) => {
    const response = await fetch(http.url, {
      method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...extra },
      body: JSON.stringify(input),
    })
    assert.match(response.headers.get('cache-control'), /no-store/)
    return { status: response.status, data: await response.json() }
  }
  const start = {action:'start'}
  assert.equal((await call(start, undefined, { Origin: 'https://wrong.example' })).status, 403)
  assert.equal((await call(start, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await call(start, 'invalid')).status, 401)
  assert.equal((await call({ ...start, actor: stranger })).status, 400)
  admitted = false
  assert.equal((await call(start)).status, 429)
  admitted = true
  assert.equal(providerChallenges, 0)
  const first = await call(start)
  assert.equal(first.status, 200)
  const verify = { action: 'verify', intentId: first.data.intentId, code: '123456' }
  assert.deepEqual(Object.keys(first.data), ['intentId'])
  assert.equal((await call(start)).status, 429)
  assert.equal((await call(verify, 'valid.other')).status, 403)
  assert.equal((await call(verify, 'valid.stranger')).status, 403)
  assert.equal((await call({ ...verify, intentId: [verify.intentId] })).status, 400)
  assert.equal(providerChecks, 0)
  for (let i=0; i<5; ++i) assert.equal((await call({ ...verify, code: '111111' })).status, 400)
  assert.equal((await call(verify)).status, 429)
  assert.equal(providerChecks, 5)
  // Advancing the fixture leaves the hourly ledger intact.
  const advance = () => db.exec("update arnite_private.account_deletion_intents set started_at=started_at-interval '61 seconds'")
  await advance()
  const second = await call(start)
  assert.equal(second.status, 200)
  mode = 'wrong-session'
  assert.equal((await call({ ...verify, intentId: second.data.intentId })).status, 503)
  mode = 'normal'
  // A mismatched provider result never releases the lease for a second attempt.
  assert.equal((await call({ ...verify, intentId: second.data.intentId })).status, 403)
  await advance()
  const third = await call(start)
  assert.equal(third.status, 200)
  await advance()
  assert.equal((await call(start)).status, 429)
  assert.equal((await call(verify)).status, 429)
  const verified = await call({ ...verify, intentId: third.data.intentId })
  assert.equal(verified.status, 200)
  assert.deepEqual(Object.keys(verified.data), ['proofId'])
  assert.equal((await call({ ...verify, intentId: third.data.intentId })).status, 429)
  const finalize = { action: 'finalize', proofId: verified.data.proofId, confirm: 'DELETE' }
  assert.equal((await call(finalize, 'valid.other')).status, 403)
  assert.equal((await call({ ...finalize, confirm: 'cancel' })).status, 400)
  const finished = await call(finalize)
  assert.deepEqual(finished, { status: 200, data: { deleted: true } })
  assert.equal((await call(finalize)).status, 403)
  assert.equal((await db.query('select count(*)::int as n from auth.users')).rows[0].n, 1)
  assert.equal((await db.query("select arnite_private.deleted_account_claim_is_blocked('email','alice@example.test') as blocked")).rows[0].blocked, true)
})
