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

test('synthetic avatar ledger enforces private access, quota, replace and cleanup boundaries', async () => {
  const db = new PGlite()
  const run = (q, params) => db.query(q, params)
  const op = async (actor, session, method, candidate = null) =>
    (await run('select public.arnite_avatar_operation($1,$2,$3,$4) obj',[actor,session,method,candidate])).rows[0].obj
  const cleanup = async (action, candidate = null) =>
    (await run('select public.arnite_avatar_cleanup($1,$2) obj',[action,candidate])).rows.map(row => row.obj)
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
      has_function_privilege('authenticated','public.arnite_avatar_cleanup(text,uuid)','execute') user_cleanup,
      has_function_privilege('service_role','public.arnite_avatar_operation(uuid,uuid,text,uuid)','execute') service_allowed`)).rows[0]
    assert.deepEqual(acl,{ anon_allowed:false, user_cleanup:false, service_allowed:true })
    assert.deepEqual(await op(one,session1,'read'),{object:null})
    await assert.rejects(op(one,session2,'read'),{code:'42501'})
    await assert.rejects(op(three,session3,'start'),{code:'42501'})
    const first = (await op(one,session1,'start')).object
    await assert.rejects(op(one,session1,'start'),{code:'PT409'})
    await assert.rejects(op(two,session2,'finish',first),{code:'PT409'})
    assert.deepEqual(await cleanup('list',first),[])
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
    assert.deepEqual(await cleanup('list',first),[first])
    assert.deepEqual(await cleanup('ack',second),[])
    assert.deepEqual(await cleanup('ack',first),[first])
    await run('delete from auth.sessions where id=$1',[session1])
    await assert.rejects(op(one,session1,'read'),{code:'42501'})
    await run('insert into auth.sessions(id,user_id) values ($1,$2)',[session1,one])
    await run('update auth.users set banned_until=now()+interval \'1 day\' where id=$1',[one])
    await assert.rejects(op(one,session1,'remove'),{code:'42501'})
    await run('delete from auth.users where id=$1',[one])
    await run('update arnite_private.avatar_files set created_at=now()-interval \'20 minutes\' where object_id=$1',[second])
    assert.deepEqual(await cleanup('list'),[second])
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
    assert.deepEqual(await cleanup('list',third),[])
    for(let i=0;i<9;i++) await op(two,session2,'remove')
    await assert.rejects(op(two,session2,'remove'),{code:'PT429'})
  } finally { await db.close() }
})
