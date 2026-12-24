import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('staged creator hierarchy, temporary expiry, indefinite ban, unban and revoked bearer sessions', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create role supabase_auth_admin nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb, banned_until timestamptz, deleted_at timestamptz);
    create table auth.sessions (id uuid primary key, user_id uuid, not_after timestamptz, aal text, factor_id uuid, created_at timestamptz, user_agent text, oauth_client_id uuid);
    create table auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text);
    create table auth.refresh_tokens (session_id uuid references auth.sessions(id) on delete cascade);
    create table auth.mfa_amr_claims (session_id uuid references auth.sessions(id) on delete cascade);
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
  const [creator, admin, delegate, member, moderator, other] = Array.from({length:6}, (_,i)=>id(i+1))
  const sid = actor=>id(10+Number(actor.slice(-2)))
  const fid = actor=>id(20+Number(actor.slice(-2)))
  const epoch = Math.floor(Date.now()/1000)
  const query = async (sql,args) => (await db.query(sql,args)).rows
  const code = e=>error=>error.code===e
  async function addSession(actor, session = sid(actor)) {
    await query("insert into auth.sessions values($1,$2,null,'aal2',$3)",[session,actor,fid(actor)])
    await query('insert into auth.refresh_tokens values($1)',[session])
    await query('insert into auth.mfa_amr_claims values($1)',[session])
  }
  for (const user of [creator, admin, delegate, member, moderator, other]) {
    await query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[user,user+'@fixture.test'])
    await query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[user])
    await query("insert into auth.mfa_factors values($1,$2,'totp','verified')",[fid(user),user])
    await addSession(user)
  }
  const bind = actor=>query('select arnite_private.bind_arnite_creator($1)',[actor])
  const enable = actor=>query('select arnite_private.enable_account_control($1)',[actor])
  await assert.rejects(bind(creator),code('42501'))
  await query("update public.arnite_profiles set role='owner' where id=$1",[creator])
  await query("update public.arnite_profiles set role='admin' where id=$1",[admin])
  await query("update public.arnite_profiles set role='moderator' where id=$1",[moderator])
  // Public and private data are distinct while moderation is active.
  await query("insert into public.arnite_posts(title,summary,body_html,published) values ('Public','Summary','Body',true),('Draft','Summary','Body',false)")
  await assert.rejects(bind(other),code('42501'))

  const as = async (actor, session = sid(actor), proof = epoch, aal='aal2') => {
    await db.exec('reset role; set role authenticated')
    await query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [actor,JSON.stringify({ sub:actor, role:'authenticated', session_id:session,aal,exp:epoch+3600,
        amr:[{method:'totp',timestamp:proof}] })])
  }
  const control = (actor, operation, hours=null)=>query('select public.arnite_restrict_account($1,$2,$3)',[actor,operation,hours])
  const role = (actor, next)=>query('select public.arnite_set_role($1,$2)',[actor,next])
  const status = async ()=>(await query('select public.arnite_account_control_status() as state'))[0].state
  const pageStatus = async targets=>(await query('select public.arnite_account_control_status_for($1::uuid[]) as state',[targets]))[0].state
  await as(creator)
  assert.deepEqual(await status(),{enabled:false})
  assert.deepEqual(await pageStatus([member]),{enabled:false})
  await assert.rejects(bind(creator),code('42501'))
  await assert.rejects(control(member,'banned'),code('PT503'))
  await assert.rejects(role(delegate,'owner'),code('22023'))
  await db.exec('reset role')
  await bind(creator)
  await assert.rejects(bind(creator),code('42501'))
  await assert.rejects(enable(other),code('42501'))
  await assert.rejects(enable(creator),code('42501'))
  for (const [n,target] of [member,delegate,other].entries()) {
    await query('update auth.users set email=$1 where id=$2',[`fake${n+1}@arnite-canary.invalid`,target])
    await query('update public.arnite_profiles set display_name=$1 where id=$2',[`Fake ${n+1}`,target])
  }
  const configure=targets=>query('select arnite_private.configure_account_control_canaries($1,$2::uuid[])',[creator,targets])
  await assert.rejects(configure([creator,delegate,other]),code('42501'))
  await assert.rejects(configure([member,member,other]),code('42501'))
  await configure([member,delegate,other])
  await enable(creator)
  await as(creator, sid(creator), epoch-310)
  await assert.rejects(control(member,'banned'),code('PT428'))
  await as(creator,sid(creator),epoch,'aal1')
  await assert.rejects(control(member,'banned'),code('PT428'))
  await as(creator)
  await assert.rejects(control(creator,'banned'),code('42501'))
  await assert.rejects(role(creator,'viewer'),code('42501'))
  await assert.rejects(control(moderator,'banned'),code('42501'))
  await role(delegate,'writer')
  await as(admin)
  await assert.rejects(role(delegate,'viewer'),code('42501'))
  await assert.rejects(role(other,'writer'),code('42501'))
  await assert.rejects(control(delegate,'banned'),code('42501'))
  await assert.rejects(control(moderator,'suspended',1),code('42501'))
  await assert.rejects(control(member,'suspended',1),code('42501'))
  await assert.rejects(control(member,'banned'),code('42501'))
  await assert.rejects(control(member,'cleared'),code('42501'))
  await assert.rejects(status(),code('42501'))
  await assert.rejects(pageStatus([member]),code('42501'))
  await as(creator)
  await control(delegate,'banned')
  await as(delegate)
  assert.deepEqual(await query('select id from public.arnite_profiles'),[])
  assert.deepEqual(await query('select title from public.arnite_posts'),[{title:'Public'}])
  await as(creator)
  await control(delegate,'cleared')
  await as(creator)
  await assert.rejects(control(member,'suspended',0),code('22023'))
  await control(member,'suspended',1)
  assert.equal((await status()).restrictions[0].status,'suspended')
  assert.equal((await pageStatus([member])).restrictions[0].id,member)
  assert.deepEqual((await pageStatus([member,moderator])).allowed_ids,[member])
  assert.deepEqual((await pageStatus([other])).restrictions,[])
  await assert.rejects(pageStatus(Array(51).fill(member)),code('22023'))
  await as(member)
  assert.deepEqual(await query('select id from public.arnite_profiles'),[])
  assert.deepEqual(await query('select title from public.arnite_posts'),[{title:'Public'}])
  const addComment = ()=>query("insert into public.arnite_comments(post_id,body) select id,'Test comment' from public.arnite_posts where published")
  await assert.rejects(addComment(),code('42501'))
  await assert.rejects(query('select public.arnite_account_access_token_hook($1)',[{user_id:member}]),code('42501'))
  await db.exec('reset role')
  assert.deepEqual(await query('select * from auth.sessions where id=$1',[sid(member)]),[])
  assert.deepEqual(await query('select * from auth.refresh_tokens where session_id=$1',[sid(member)]),[])
  assert.deepEqual(await query('select * from auth.mfa_amr_claims where session_id=$1',[sid(member)]),[])
  const hookEvent = { user_id: member, claims: { sub:member }, authentication_method:'password' }
  const hook = async ()=>(await query('select public.arnite_account_access_token_hook($1) as output',[hookEvent]))[0].output
  await db.exec('set role supabase_auth_admin')
  assert.equal((await hook()).error.http_code,403)
  await db.exec('reset role')
  await query("update arnite_private.account_restrictions set expires_at=statement_timestamp()-interval '1 second' where account_id=$1",[member])
  await db.exec('set role supabase_auth_admin')
  assert.deepEqual(await hook(),hookEvent)
  await as(member)
  await assert.rejects(addComment(),code('42501'))
  await db.exec('reset role')
  const current = id(37)
  await addSession(member,current)
  await as(member,current)
  await addComment()

  await as(creator)
  await control(member,'banned')
  await db.exec('reset role; set role supabase_auth_admin')
  assert.equal((await hook()).error.http_code,403)
  await as(creator)
  await control(member,'cleared')
  await db.exec('reset role; set role supabase_auth_admin')
  assert.deepEqual(await hook(),hookEvent)
  await as(member,current)
  await assert.rejects(addComment(),code('42501'))
  await db.exec('reset role')
  await assert.rejects(query("update public.arnite_profiles set role='viewer' where id=$1",[creator]),code('42501'))
  assert.equal((await query('select role from public.arnite_profiles where id=$1',[creator]))[0].role,'owner')
  const normalHook={user_id:moderator,claims:{sub:moderator},authentication_method:'password'}
  await db.exec('set role supabase_auth_admin')
  assert.deepEqual((await query('select public.arnite_account_access_token_hook($1) as output',[normalHook]))[0].output,normalHook)
  await db.exec('reset role')
  await query('select arnite_private.disable_account_control_canary($1)',[creator])
  await as(creator)
  assert.deepEqual(await pageStatus([member]),{enabled:false})
  await assert.rejects(control(member,'banned'),code('PT503'))
  await db.exec('reset role')
  assert.deepEqual((await query('select action from arnite_private.account_control_events order by event_id')).map(x=>x.action),
    ['banned','cleared','suspended','banned','cleared'])
})
