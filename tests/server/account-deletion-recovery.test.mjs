import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const fixture = '10000000-0000-4000-8000-000000000001'
const fixture2 = '10000000-0000-4000-8000-000000000002'

test('seven-day private erasure queue serializes scheduling, cancellation and finalizer eligibility', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
    create schema auth; create schema arnite_private;
    create table auth.users (id uuid primary key);
    create function public.arnite_finalize_self_deletion(uuid,uuid,uuid) returns boolean language sql as 'select true';
    revoke all on function public.arnite_finalize_self_deletion(uuid,uuid,uuid) from public;
    grant execute on function public.arnite_finalize_self_deletion(uuid,uuid,uuid) to service_role;
  `)
  await db.exec(await readFile(new URL('../../docs/rollouts/account-deletion-recovery.sql', import.meta.url), 'utf8'))
  const value = async (sql, args = []) => (await db.query(sql,args)).rows[0].value
  const call = (op, id = fixture) => value('select arnite_private.' + op + '($1) as value', [id])
  await db.query('insert into auth.users values ($1),($2)', [fixture, fixture2])
  const first = await call('schedule_account_erasure')
  assert.equal(+await call('schedule_account_erasure'), +first)
  assert.equal(await value("select extract(epoch from (purge_after-scheduled_at))::integer as value from arnite_private.account_deletion_grace where user_id=$1", [fixture]), 604800)
  assert.equal(await call('lock_due_account_erasure'), false)
  assert.equal(await call('cancel_account_erasure'), true)
  assert.equal(await call('cancel_account_erasure'), false)
  assert.equal(await call('lock_due_account_erasure'), false)
  assert.equal(await value('select count(*)::int as value from auth.users'), 2)
  await db.query("insert into arnite_private.account_deletion_grace select $1,statement_timestamp()-interval '169 hours',statement_timestamp()-interval '1 hour'", [fixture2])
  assert.equal(await call('cancel_account_erasure', fixture2), false)
  await db.exec('begin')
  assert.equal(await call('lock_due_account_erasure', fixture2), true)
  await db.exec('rollback')
  assert.equal(await call('lock_due_account_erasure', fixture2), true, 'a failed worker must be able to retry')
  assert.equal(await value('select count(*)::int as value from auth.users'), 2, 'eligibility must not erase anything')
  assert.equal(await value("select has_table_privilege('authenticated','arnite_private.account_deletion_grace','SELECT') as value"), false)
  for (const role of ['anon','authenticated','service_role','supabase_auth_admin']) {
    assert.equal(await value('select has_function_privilege($1, $2, \'EXECUTE\') as value',[role,'arnite_private.cancel_account_erasure(uuid)']),false)
    assert.equal(await value('select has_function_privilege($1, $2, \'EXECUTE\') as value',[role,'public.arnite_finalize_self_deletion(uuid,uuid,uuid)']),false)
  }
})

test('real private grace and final erasure preserve recovered data and record cooldown only on purge', async t => {
  const db = new PGlite({ extensions: { pgcrypto } })
  t.after(() => db.close())
  const run = async path => db.exec(await readFile(new URL('../../docs/rollouts/' + path, import.meta.url), 'utf8'))
  for (const source of ['account-deletion-fixture.sql','account-deletion-cooldown.sql','account-deletion-transaction.sql','account-deletion-recovery.sql']) await run(source)
  const val = async (sql, params = []) => (await db.query(sql, params)).rows[0].value
  const call = (fn, id = fixture) => val('select arnite_private.' + fn + '($1) as value', [id])
  const session = '20000000-0000-4000-8000-000000000001'
  await db.exec("select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'arnite_deleted_account_cooldown_hmac')")
  await db.query("insert into auth.users (id,email,email_confirmed_at) values ($1,'member@example.test',now()),($2,'other@example.test',now())", [fixture,fixture2])
  await db.query("insert into public.arnite_profiles values ($1,'viewer'),($2,'owner')", [fixture,fixture2])
  await db.query("insert into public.arnite_comments values ($1,'Member','First'),($2,'Owner','Unrelated')", [fixture,fixture2])
  await db.query("insert into auth.sessions (id,user_id) values ($1,$2)", [session,fixture])
  await db.query("insert into auth.identities values ($1,'github','70001')", [fixture])
  const advance = () => db.query("update arnite_private.account_deletion_grace set scheduled_at=now()-interval '169 hours',purge_after=now()-interval '1 hour' where user_id=$1",[fixture])
  const hasAccount = () => val("select exists(select 1 from auth.users where id=$1) as value",[fixture])
  const claims = () => val("select count(*)::int as value from arnite_private.deleted_account_cooldown")
  await call('schedule_account_erasure')
  await advance()
  assert.equal(await call('finalize_due_account_erasure'), false, 'default flag is off')
  await db.exec('update arnite_private.deleted_account_cooldown_config set enforcing=true,self_deletion_enabled=true')
  await db.query('delete from arnite_private.account_deletion_grace where user_id=$1',[fixture])
  await call('schedule_account_erasure')
  assert.equal(await call('finalize_due_account_erasure'), false, 'whole grace window remains')
  assert.equal(await call('cancel_account_erasure'), true)
  assert.equal(await hasAccount(), true)
  assert.equal(await claims(), 0)
  assert.equal(await val("select body as value from public.arnite_comments where user_id=$1",[fixture]),'First')
  await call('schedule_account_erasure')
  await advance()
  assert.equal(await call('cancel_account_erasure'), false, 'expired request cannot be reversed')
  await db.query('insert into arnite_private.account_deletion_holds values ($1)',[fixture])
  assert.equal(await call('finalize_due_account_erasure'), false)
  await db.query('delete from arnite_private.account_deletion_holds where user_id=$1',[fixture])
  await db.query('insert into storage.objects (owner) values ($1)',[fixture])
  assert.equal(await call('finalize_due_account_erasure'), false)
  await db.query('delete from storage.objects where owner=$1',[fixture])
  await db.exec('create table synthetic_fk_hold (id uuid references auth.users(id) on delete restrict)')
  await db.query('insert into synthetic_fk_hold values ($1)',[fixture])
  await assert.rejects(call('finalize_due_account_erasure'), error => ['23001', '23503'].includes(error.code) && error.constraint === 'synthetic_fk_hold_id_fkey')
  assert.equal(await claims(), 0, 'failed finalization rolls back the signup hold')
  assert.equal(await val("select body as value from public.arnite_comments where user_id=$1",[fixture]),'First')
  await db.query('delete from synthetic_fk_hold where id=$1',[fixture])
  assert.equal(await call('finalize_due_account_erasure'), true)
  assert.equal(await call('finalize_due_account_erasure'), false, 'worker retry is a no-op')
  assert.equal(await hasAccount(), false)
  assert.equal(await claims(), 2)
  assert.equal(await val("select count(*)::int as value from arnite_private.deleted_account_cooldown where expires_at > now()+interval '719 hours'"),2)
  assert.equal(await val("select count(*)::int as value from auth.sessions where user_id=$1",[fixture]),0)
  assert.equal(await val("select body as value from public.arnite_comments where user_id=$1",[fixture2]),'Unrelated')
  for (const role of ['anon','authenticated','service_role','supabase_auth_admin']) {
    assert.equal(await val("select has_function_privilege($1,'arnite_private.finalize_due_account_erasure(uuid)','EXECUTE') as value",[role]),false)
  }
})
