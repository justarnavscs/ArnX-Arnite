import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('Notification Editor is scoped and only an owner with recent TOTP can assign or revoke it', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    create table auth.sessions (id uuid primary key, user_id uuid, not_after timestamptz, aal text, factor_id uuid);
    create table auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    create function auth.jwt() returns jsonb language sql stable as
      'select nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb';
    grant usage on schema auth to anon, authenticated;
  `)
  for (const file of (await readdir('supabase/migrations')).filter(n => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/' + file,'utf8'))
  }
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
  const [owner, admin, delegate, ownerSession, delegateSession, ownerFactor, delegateFactor, sendId, followupId] =
    Array.from({ length: 9 }, (_, i) => id(i + 1))
  const seconds = Math.floor(Date.now()/1000)
  const rows = async (sql, args) => (await db.query(sql,args)).rows
  const code = e => error => error.code === e
  for (const user of [owner,admin,delegate]) {
    await rows('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[user,user+'@test'])
    await rows("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[user])
  }
  await rows("update public.arnite_profiles set role='owner' where id=$1",[owner])
  await rows("update public.arnite_profiles set role='admin' where id=$1",[admin])
  for (const [actor,sid,fid] of [[owner,ownerSession,ownerFactor],[delegate,delegateSession,delegateFactor]]) {
    await rows("insert into auth.sessions values($1,$2,null,'aal2',$3)",[sid,actor,fid])
    await rows("insert into auth.mfa_factors values($1,$2,'totp','verified')",[fid,actor])
  }

  async function as(actor, sid, verifiedAt = seconds, aal = 'aal2') {
    await db.exec('reset role; set role authenticated')
    await rows("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [actor,JSON.stringify({ sub: actor, role:'authenticated', session_id:sid, aal,
        amr:[{method:'totp',timestamp:verifiedAt}] })])
  }
  const choose = (value, target = delegate) => rows('select public.arnite_set_role($1,$2)',[target,value])
  await as(owner,ownerSession)
  await assert.rejects(choose('notification_editor'),code('PT503'))
  await db.exec("reset role; update arnite_private.push_step_up_rollout set legacy_allowed=false")
  await as(admin,ownerSession)
  await assert.rejects(choose('notification_editor'),code('42501'))
  await as(owner,ownerSession,seconds-310)
  await assert.rejects(choose('notification_editor'),code('PT428'))
  await as(owner,ownerSession,seconds,'aal1')
  await assert.rejects(choose('notification_editor'),code('PT428'))
  await as(owner,ownerSession)
  await choose('notification_editor')

  await as(admin,ownerSession)
  await assert.rejects(choose('commenter'),code('42501'))
  await as(delegate,delegateSession)
  assert.deepEqual(await rows('select id,role from public.arnite_profiles order by id'),[{ id:delegate,role:'notification_editor' }])
  await assert.rejects(choose('admin',admin),code('42501'))
  await assert.rejects(rows('select public.arnite_publish_site_draft(1,1)'),code('42501'))
  await assert.rejects(rows("select public.arnite_newsletter_dispatch('campaigns','{}')"),code('42501'))
  await assert.rejects(rows('select public.arnite_owner_notification_activity()'),code('42501'))
  await assert.rejects(rows('select public.arnite_security_activity($1,true)',[delegate]),code('42501'))
  await assert.rejects(rows('select * from arnite_private.push_subscriptions'),code('42501'))
  const guardedSend = (when = seconds, request = sendId) => rows(
    'select * from public.arnite_claim_verified_push_broadcast($1,$2,$3,$4)',[delegate,request,delegateSession,when])
  await assert.rejects(guardedSend(),code('42501'))
  await db.exec('reset role; set role service_role')
  await assert.rejects(rows('select * from public.arnite_claim_push_broadcast($1,$2)',[delegate,sendId]),code('PT428'))
  await assert.rejects(guardedSend(seconds-310),code('PT428'))
  assert.deepEqual(await guardedSend(),[])
  const record = actor => rows(
    'select public.arnite_record_push_activity($1,$2,0,0,0,0,0) as recorded',[actor,sendId])
  assert.equal((await record(owner))[0].recorded,false)
  assert.equal((await record(delegate))[0].recorded,true)
  await assert.rejects(guardedSend(seconds,followupId),code('PT429'))

  await as(owner,ownerSession,seconds-310)
  await assert.rejects(choose('commenter'),code('PT428'))
  await as(owner,ownerSession)
  await choose('commenter')
  await db.exec('reset role; set role service_role')
  await assert.rejects(guardedSend(seconds,followupId),code('42501'))
})
