import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
const migration = readFileSync(new URL('../../docs/rollouts/arnite-avatar-storage.sql', import.meta.url),'utf8')

const one = '00000000-0000-4000-8000-000000000001'
const two = '00000000-0000-4000-8000-000000000002'
const three = '00000000-0000-4000-8000-000000000003'
const session1 = '10000000-0000-4000-8000-000000000001'
const session2 = '10000000-0000-4000-8000-000000000002'
const session3 = '10000000-0000-4000-8000-000000000003'
const lease1 = '20000000-0000-4000-8000-000000000001'
const lease2 = '20000000-0000-4000-8000-000000000002'
const lease3 = '20000000-0000-4000-8000-000000000003'

test('synthetic avatar ledger enforces private access, quota, replace and cleanup boundaries', async () => {
  const db = new PGlite()
  const run = (q, params) => db.query(q, params)
  const op = async (actor, session, method, candidate = null) =>
    (await run('select public.arnite_avatar_operation($1,$2,$3,$4) obj',[actor,session,method,candidate])).rows[0].obj
  const cleanup = async (action, candidate = null, lease = lease1) =>
    (await run('select public.arnite_avatar_cleanup($1,$2,$3) obj',[action,candidate,lease])).rows.map(row => row.obj)
  try {
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin; create role supabase_auth_admin nologin;
      create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,deleted_at timestamptz,banned_until timestamptz);
      create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade,not_after timestamptz,aal text,factor_id uuid,oauth_client_id uuid,created_at timestamptz default now(),user_agent text);
      create table auth.mfa_factors(id uuid primary key,user_id uuid,factor_type text,status text);
      create table auth.refresh_tokens(session_id uuid references auth.sessions(id) on delete cascade);
      create table auth.mfa_amr_claims(session_id uuid references auth.sessions(id) on delete cascade);
      create function auth.uid() returns uuid language sql stable as
        'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
      create function auth.jwt() returns jsonb language sql stable as
        'select nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb';
      grant usage on schema auth to anon, authenticated;
      `)
    const folder=new URL('../../supabase/migrations/',import.meta.url)
    for(const file of readdirSync(folder).filter(x=>x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(file,folder),'utf8'))
    for (const [id,sid] of [[one,session1],[two,session2],[three,session3]]) {
      await run('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@fixture.test'])
      await run('insert into auth.sessions(id,user_id) values($1,$2)',[sid,id])
    }
    for(const id of [one,two]) await run("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[id])
    // Install exact independent general-native moderation proposal in this
    // synthetic PostgreSQL fixture only; no production migrations or users.
    await db.exec(readFileSync(new URL('../../docs/rollouts/arnite-general-native-moderation.sql',import.meta.url),'utf8'))
    await db.exec(migration)
    const acl = (await run(`select has_function_privilege('anon','public.arnite_avatar_operation(uuid,uuid,text,uuid)','execute') anon_allowed,
      has_function_privilege('authenticated','public.arnite_avatar_cleanup(text,uuid,uuid)','execute') user_cleanup,
      has_function_privilege('anon','public.arnite_avatar_cleanup(text,uuid,uuid)','execute') anon_cleanup,
      has_function_privilege('service_role','public.arnite_avatar_cleanup(text,uuid,uuid)','execute') scoped_cleanup,
      has_table_privilege('authenticated','arnite_private.avatar_cleanup_budget','select') user_budget,
      has_function_privilege('service_role','public.arnite_avatar_operation(uuid,uuid,text,uuid)','execute') service_allowed`)).rows[0]
    assert.deepEqual(acl,{ anon_allowed:false, user_cleanup:false, anon_cleanup:false, scoped_cleanup:true, user_budget:false, service_allowed:true })
    // Restricted worker is initially NOLOGIN. This is an isolated fixture, not hosted activation.
    await db.exec(readFileSync(new URL('../../docs/rollouts/arnite-avatar-worker-role.sql',import.meta.url),'utf8'))
    assert.deepEqual((await run("select rolcanlogin,rolbypassrls,rolcreaterole,rolsuper from pg_roles where rolname='arnite_avatar_worker'")).rows[0],{rolcanlogin:false,rolbypassrls:false,rolcreaterole:false,rolsuper:false})
    await db.exec('set session authorization arnite_avatar_worker')
    try {
      assert.deepEqual(await op(one,session1,'read'),{object:null})
      await assert.rejects(op(one,session2,'read'),{code:'42501'})
      await assert.rejects(run('select email from auth.users'),{code:'42501'})
      await assert.rejects(run('select * from public.arnite_profiles'),{code:'42501'})
      await assert.rejects(run('select * from arnite_private.avatar_files'),{code:'42501'})
      await assert.rejects(run('set role service_role'),{code:'42501'})
      assert.deepEqual(await cleanup('claim_daily',null,lease1),[])
    } finally { await db.exec('reset session authorization') }
    assert.equal((await run("select has_function_privilege('service_role','public.arnite_avatar_operation(uuid,uuid,text,uuid)','execute') allowed")).rows[0].allowed,false)
    // Reset fixture-only daily allowance; grant remains scoped for worker.
    await run('delete from arnite_private.avatar_cleanup_budget')
    assert.deepEqual(await op(one,session1,'read'),{object:null})
    await assert.rejects(op(one,session2,'read'),{code:'42501'})
    await assert.rejects(op(three,session3,'start'),{code:'42501'})
    const first = (await op(one,session1,'start')).object
    await assert.rejects(op(one,session1,'start'),{code:'PT409'})
    await assert.rejects(op(two,session2,'finish',first),{code:'PT409'})
    assert.deepEqual(await cleanup('claim',first,lease1),[])
    assert.deepEqual(await op(one,session1,'finish',first),{previous:null})
    assert.deepEqual(await op(one,session1,'finish',first),{previous:null})
    assert.deepEqual(await op(one,session1,'read'),{object:first})
    await run("update arnite_private.avatar_read_usage set reads=10 where owner_id=$1",[one])
    assert.deepEqual(await op(one,session1,'read'),{object:null,photoPresent:true,temporarilyUnavailable:true})
    assert.deepEqual(await op(one,session1,'read_check'),{object:first})
    await run("update arnite_private.avatar_read_usage set reads=1 where owner_id=$1",[one])
    await run("update arnite_private.avatar_site_reads set reads=200")
    assert.deepEqual(await op(one,session1,'read'),{object:null,photoPresent:true,temporarilyUnavailable:true})
    assert.deepEqual(await op(one,session1,'read_check'),{object:first})
    await run("update arnite_private.avatar_site_reads set reads=1")
    assert.deepEqual(await op(two,session2,'read'),{object:null})
    await assert.rejects(op(one,session1,'start'),{code:'PT429'})
    await run('update arnite_private.avatar_usage set last_attempt=now()-interval \'2 minutes\' where owner_id=$1',[one])
    const second = (await op(one,session1,'start')).object
    assert.deepEqual(await op(one,session1,'finish',second),{previous:first})
    assert.deepEqual(await cleanup('claim',first,lease1),[first])
    assert.deepEqual(await cleanup('claim',first,lease2),[])
    assert.deepEqual(await cleanup('ack',second,lease1),[])
    assert.deepEqual(await cleanup('ack',first,lease2),[])
    assert.deepEqual(await cleanup('ack',first,lease1),[first])
    await run('delete from auth.sessions where id=$1',[session1])
    await assert.rejects(op(one,session1,'read'),{code:'42501'})
    await run('insert into auth.sessions(id,user_id) values ($1,$2)',[session1,one])
    await run('update auth.users set banned_until=now()+interval \'1 day\' where id=$1',[one])
    await assert.rejects(op(one,session1,'remove'),{code:'42501'})
    await run('delete from auth.users where id=$1',[one])
    await run('update arnite_private.avatar_files set created_at=now()-interval \'20 minutes\' where object_id=$1',[second])
    assert.deepEqual(await cleanup('claim_daily',null,lease2),[second])
    assert.deepEqual(await cleanup('claim_daily',null,lease3),[])
    assert.deepEqual(await cleanup('ack',second,lease3),[])
    await run("update arnite_private.avatar_files set cleanup_claim_until=now()-interval '1 minute' where object_id=$1",[second])
    assert.deepEqual(await cleanup('ack',second,lease2),[])
    assert.deepEqual(await cleanup('claim',second,lease3),[second])
    assert.deepEqual(await cleanup('ack',second,lease3),[second])
    await run("insert into arnite_private.general_moderation_targets(account_id,status,request_id) values($1,'pending_restrict',gen_random_uuid())",[two])
    for(const status of ['pending_restrict','pending_clear','banned']) {
      await run("update arnite_private.general_moderation_targets set status=$2 where account_id=$1",[two,status])
      await assert.rejects(op(two,session2,'read'),{code:'42501'})
      await assert.rejects(op(two,session2,'start'),{code:'42501'})
    }
    await run("update arnite_private.general_moderation_targets set status='suspended',expires_at=now()+interval '1 hour' where account_id=$1",[two])
    await assert.rejects(op(two,session2,'read_check'),{code:'42501'})
    await run("update arnite_private.general_moderation_targets set status='cleared',expires_at=null where account_id=$1",[two])
    await run('delete from auth.sessions where id=$1',[session2])
    await assert.rejects(op(two,session2,'read'),{code:'42501'})
    await run('insert into auth.sessions(id,user_id,oauth_client_id) values($1,$2,$3)',[session2,two,three])
    await assert.rejects(op(two,session2,'read'),{code:'42501'})
    await run('update auth.sessions set oauth_client_id=null where id=$1',[session2])
    await run("update arnite_private.avatar_site_usage set attempts=30")
    await assert.rejects(op(two,session2,'start'),{code:'PT429'})
    await run("update arnite_private.avatar_site_usage set attempts=2")
    const third = (await op(two,session2,'start')).object
    await op(two,session2,'remove')
    await assert.rejects(op(two,session2,'finish',third),{code:'PT409'})
    assert.deepEqual(await cleanup('claim',third,lease1),[])
    for(let i=0;i<9;i++) await op(two,session2,'remove')
    await assert.rejects(op(two,session2,'remove'),{code:'PT429'})
    // A new UTC day admits exactly one bounded batch; unacknowledged rows
    // stay durable and an unrelated claim cannot acknowledge any of them.
    await run("insert into arnite_private.avatar_files(state,created_at,cleanup_after) select 'retired',now()-interval '1 day',now()-interval '1 hour' from generate_series(1,65)")
    await run("update arnite_private.avatar_cleanup_budget set utc_day=(now() at time zone 'UTC')::date-1")
    const batch = await cleanup('claim_daily',null,lease1)
    assert.equal(batch.length,60)
    assert.equal(new Set(batch).size,60)
    assert.deepEqual(await cleanup('claim_daily',null,lease2),[])
    assert.deepEqual(await cleanup('ack',batch[0],lease2),[])
    assert.deepEqual(await cleanup('ack',batch[0],lease1),[batch[0]])
    assert.equal((await run("select count(*)::int c from arnite_private.avatar_files where cleanup_claim=$1",[lease1])).rows[0].c,59)
  } finally { await db.close() }
})
