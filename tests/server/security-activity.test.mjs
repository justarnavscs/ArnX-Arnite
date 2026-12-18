import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const OWNER = '10000000-0000-4000-8000-000000000201'
const ADMIN = '10000000-0000-4000-8000-000000000202'
const MEMBER = '10000000-0000-4000-8000-000000000203'
const OTHER = '10000000-0000-4000-8000-000000000204'
const UNKNOWN = '10000000-0000-4000-8000-000000000205'
const NIL = '00000000-0000-0000-0000-000000000000'

test('security activity is scoped, sanitized and capped by the database', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    create table auth.sessions (id uuid primary key, user_id uuid not null, not_after timestamptz);
    create table auth.audit_log_entries (
      instance_id uuid, id uuid primary key default gen_random_uuid(),
      payload json, created_at timestamptz, ip_address text
    );
    create function auth.jwt() returns jsonb language sql stable as
      'select coalesce(nullif(current_setting(''request.jwt.claims'', true), ''''), ''{}'')::jsonb';
    create function auth.uid() returns uuid language sql stable as
      'select nullif(auth.jwt()->>''sub'', '''')::uuid';
    grant usage on schema auth to anon, authenticated;
  `)
  const dir = 'supabase/migrations/'
  for (const filename of (await readdir(dir)).filter(x => x.endsWith('.sql')).sort()) {
    await db.exec(await readFile(dir + filename, 'utf8'))
  }
  const sid = (id) => id.replace('10000000', '20000000')
  for (const id of [OWNER, ADMIN, MEMBER, OTHER]) {
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [id, id + '@example.test'])
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)', [sid(id), id])
  }
  await db.query("update public.arnite_profiles set role='owner' where id=$1", [OWNER])
  await db.query("update public.arnite_profiles set role='admin' where id=$1", [ADMIN])
  for (const id of [OWNER, ADMIN, MEMBER]) {
    await db.query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')", [id])
  }
  async function as(role, sub = '', extra = {}) {
    await db.exec('reset role; set role ' + role)
    await db.query("select set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ sub, session_id: sid(sub), ...extra })])
  }
  const read = async (id, siteWide = false) => (await db.query(
    'select public.arnite_security_activity($1,$2) as rows', [id, siteWide])).rows[0].rows
  const denied = error => error.code === '42501'
  const put = (id, action, age = '5 minutes', instance = NIL) => db.query(`
    insert into auth.audit_log_entries(instance_id, payload, ip_address, created_at)
    values($1, jsonb_build_object('actor_id', $2::text, 'action', $3::text,
      'actor_username', 'private@example.test', 'traits', '{"code":"code-fixture","token":"private-token"}'::jsonb),
      '192.0.2.40', statement_timestamp()-$4::interval)
  `, [instance, id, action, age])

  await as('anon', OWNER)
  await assert.rejects(read(OWNER, true), denied)
  await as('service_role', OWNER)
  await assert.rejects(read(OWNER, true), denied)
  await as('authenticated', OWNER)
  assert.deepEqual(await read(OWNER, true), [], 'empty collection does not fabricate a history')
  await assert.rejects(read(OWNER, null), denied)
  await assert.rejects(db.query('select * from auth.audit_log_entries'), denied)
  await assert.rejects(db.query("insert into auth.audit_log_entries(created_at) values(now())"), denied)

  await db.exec('reset role')
  await put(MEMBER, 'login', '10 seconds')
  await put(MEMBER, 'verification_attempted', '15 seconds')
  await put(ADMIN, 'user_updated_password', '20 seconds')
  await put(OTHER, 'identity_linked', '25 seconds')
  await put(MEMBER, 'token_refreshed', '1 second')
  await put(MEMBER, 'passkey_created', '31 days')
  await put(MEMBER, 'passkey_deleted', '-1 day')
  await put(MEMBER, 'logout', '1 second', MEMBER)
  await put(UNKNOWN, 'logout', '1 second')
  await put('malformed', 'logout', '1 second')

  await as('authenticated', MEMBER)
  const personal = await read(MEMBER)
  assert.deepEqual(personal.map(x => x.kind), ['login', 'verification_attempted'])
  assert.ok(personal.every(x => Object.keys(x).sort().join(',') === 'at,kind'))
  await assert.rejects(read(ADMIN), denied)
  await assert.rejects(read(MEMBER, true), denied)
  await as('authenticated', OTHER)
  await assert.rejects(read(OTHER), denied, 'an account without current acknowledgment is denied')
  await as('authenticated', ADMIN, { app_metadata: { role: 'owner' } })
  assert.deepEqual((await read(ADMIN)).map(x => x.kind), ['user_updated_password'])
  await assert.rejects(read(ADMIN, true), denied)
  await assert.rejects(db.query('select arnite_private.security_activity($1,true)', [ADMIN]), denied)
  await as('authenticated', MEMBER, { session_id: sid(ADMIN) })
  await assert.rejects(read(MEMBER), denied)
  await as('authenticated', OWNER, { session_id: 'nonsense' })
  await assert.rejects(read(OWNER, true), denied)
  await as('authenticated', OWNER, { is_anonymous: true })
  await assert.rejects(read(OWNER, true), denied)

  await as('authenticated', OWNER)
  const ownerRows = await read(OWNER, true)
  assert.deepEqual(ownerRows.map(x => x.kind), ['login', 'verification_attempted', 'user_updated_password', 'identity_linked'])
  assert.ok(ownerRows.every(x => Object.keys(x).sort().join(',') === 'account_ref,at,kind' && /^[a-f0-9]{12}$/.test(x.account_ref)))
  assert.equal(ownerRows[0].account_ref, ownerRows[1].account_ref)
  assert.notEqual(ownerRows[1].account_ref, ownerRows[2].account_ref)
  assert.doesNotMatch(JSON.stringify(ownerRows), /private|192\.0\.2\.40|actor_id|token|payload|instance_id|example\.test/)
  assert.deepEqual(await read(OWNER), [], 'an owner does not receive site-wide rows by default')

  await db.exec('reset role')
  await db.query(`
    insert into auth.audit_log_entries(instance_id, payload, created_at)
    select $1, jsonb_build_object('actor_id',$2::text,'action','logout'),
      statement_timestamp() - sequence * interval '1 millisecond'
    from generate_series(1,60) as sequence
  `, [NIL, MEMBER])
  await as('authenticated', OWNER)
  assert.equal((await read(OWNER, true)).length, 50)
  await as('authenticated', MEMBER)
  assert.equal((await read(MEMBER)).length, 50)
  await db.exec('reset role')
  await db.query("update auth.sessions set not_after=now()-interval '1 minute' where id=$1", [sid(MEMBER)])
  await as('authenticated', MEMBER)
  await assert.rejects(read(MEMBER), denied)
  await db.exec('reset role')
  await db.query('delete from auth.sessions where id=$1', [sid(OWNER)])
  await as('authenticated', OWNER)
  await assert.rejects(read(OWNER, true), denied)
  await db.exec('reset role')
  await db.exec("update arnite_private.account_policy_config set current_version='2099-01-01'")
  await as('authenticated', ADMIN)
  await assert.rejects(read(ADMIN), denied)
})
