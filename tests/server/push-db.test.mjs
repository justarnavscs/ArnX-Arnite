import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

test('isolated Postgres denies raw browser access and checks account consent, withdrawal and owner cooldown', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb, banned_until timestamptz, deleted_at timestamptz);
  create table auth.sessions (id uuid primary key, user_id uuid, not_after timestamptz, aal text, factor_id uuid);
  create table auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text);
  create function auth.uid() returns uuid language sql stable as
  'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
  grant usage on schema auth to anon, authenticated;
  `)
  for (const name of (await readdir('supabase/migrations')).sort()) await db.exec(await readFile('supabase/migrations/' + name, 'utf8'))
  const owner = '00000000-0000-4000-8000-000000000001', member = '00000000-0000-4000-8000-000000000002'
  const request = '00000000-0000-4000-8000-000000000003'
  const address = 'https://fcm.googleapis.com/fcm/send/FixtureToken-123456789'
  const now = '2026-12-14'
  const rows = (sql, params) => db.query(sql, params).then(({ rows }) => rows)
  const code = (expected) => (error) => error.code === expected
  const subscription = (actor, operation, ep = address) =>
    rows('select public.arnite_push_subscription($1,$2,$3,$4,$5) active',[actor,operation,ep,'A'.repeat(87),'L'.repeat(22)]).then(rs => rs[0].active)
  const session = '00000000-0000-4000-8000-000000000011'
  const ownerFactor = '00000000-0000-4000-8000-000000000012'
  const wrongSession = '00000000-0000-4000-8000-000000000013'
  const next = '00000000-0000-4000-8000-000000000014'
  const epoch = Math.floor(Date.now() / 1000)
  const stepUp = (actor = owner, sessionId = session, seconds = epoch, id = next) =>
    rows('select * from public.arnite_claim_verified_push_broadcast($1,$2,$3,$4)',[actor,id,sessionId,seconds])
  const claim = (actor, id = request) => rows('select * from public.arnite_claim_push_broadcast($1,$2)',[actor,id])
  for (const id of [owner,member]) await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[id,id+'@test'])
  await db.query("update public.arnite_profiles set role='owner' where id=$1",[owner])
  await db.exec('set role authenticated')
  await assert.rejects(subscription(member,'add'),code('42501'))
  await assert.rejects(claim(owner),code('42501'))
  await assert.rejects(stepUp(),code('42501'))
  await assert.rejects(rows('select * from arnite_private.push_step_up_rollout'),code('42501'))
  await assert.rejects(rows('select * from arnite_private.push_subscriptions'),code('42501'))
  await db.exec('reset role; set role service_role')
  await assert.rejects(subscription(member,'add'),code('42501'))
  await assert.rejects(claim(owner),code('42501'))
  await db.exec('reset role')
  for (const id of [owner,member]) await rows('insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,$2)',[id,now])
  await db.exec('set role service_role')
  assert.equal(await subscription(member,'add'),true)
  assert.equal(await subscription(member,'status'),true)
  assert.equal(await subscription(owner,'status'),false)
  await assert.rejects(subscription(owner,'add'),code('PT409'))
  assert.equal(await subscription(owner,'remove'),false)
  assert.equal(await subscription(member,'status'),true)
  await assert.rejects(claim(member),code('42501'))
  assert.deepEqual((await claim(owner)).map(r=>r.endpoint),[address])
  await assert.rejects(claim(owner),code('PT409'))
  await assert.rejects(claim(owner,'00000000-0000-4000-8000-000000000004'),code('PT429'))
  assert.equal(await subscription(member,'remove'),false)
  assert.equal(await subscription(member,'status'),false)
  await db.exec('reset role')
  await rows("insert into auth.mfa_factors values ($1,$2,'totp','verified')",[ownerFactor,owner])
  await rows("insert into auth.sessions values ($1,$2,null,'aal2',$3), ($4,$5,null,'aal2',$3)",
    [session,owner,ownerFactor,wrongSession,member])
  await db.exec("update arnite_private.push_step_up_rollout set legacy_allowed=false; delete from arnite_private.push_broadcasts")
  await db.exec('set role service_role')
  await assert.rejects(rows('select * from arnite_private.claim_push_broadcast($1,$2)',[owner,next]),code('42501'))
  await assert.rejects(claim(owner,next),code('PT428'))
  await assert.rejects(stepUp(owner, session, epoch-301),code('PT428'))
  await assert.rejects(stepUp(owner, session, epoch+60),code('PT428'))
  await assert.rejects(stepUp(owner, wrongSession),code('42501'))
  await assert.rejects(stepUp(member, wrongSession),code('42501'))
  await db.exec("reset role; update auth.sessions set not_after=statement_timestamp() - interval '1 second'; set role service_role")
  await assert.rejects(stepUp(),code('42501'))
  await db.exec("reset role; update auth.sessions set not_after=null, aal='aal1'; set role service_role")
  await assert.rejects(stepUp(),code('PT428'))
  await db.exec("reset role; update auth.sessions set aal='aal2'; update auth.mfa_factors set status='unverified'; set role service_role")
  await assert.rejects(stepUp(),code('PT428'))
  await db.exec("reset role; update auth.mfa_factors set status='verified'; set role service_role")
  assert.deepEqual(await stepUp(),[])
  await assert.rejects(stepUp(),code('PT409'))
  await db.exec('reset role')
  await rows('delete from auth.sessions where id=$1',[session])
  await db.exec('set role service_role')
  await assert.rejects(stepUp(),code('42501'))
  console.log('PostgreSQL fixture passed: browser roles cannot access endpoints/RPCs, explicit acknowledged account required, per-account withdrawal and ownership, owner broadcast, duplicate and cooldown guards.')
})
