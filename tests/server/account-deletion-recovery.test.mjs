import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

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
