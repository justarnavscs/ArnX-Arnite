import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const BASELINE=[
  "supabase/migrations/20261211005443_arnite_accounts.sql",
  "supabase/migrations/20261211011113_arnite_roles_and_blog.sql",
  "supabase/migrations/20261211035237_arnite_write_rate_limits.sql",
  "supabase/migrations/20261214060731_arnite_owner_site_editor.sql",
  "supabase/migrations/20261214071230_arnite_newsletter.sql",
  "supabase/migrations/20261214071319_arnite_account_acknowledgments.sql",
  "supabase/migrations/20261214072248_arnite_browser_push.sql",
  "supabase/migrations/20261216163634_arnite_owner_notification_activity.sql",
  "supabase/migrations/20261218010611_arnite_security_activity.sql",
  "supabase/migrations/20261221100000_arnite_write_limit_coverage.sql",
  "supabase/migrations/20261222004000_arnite_least_privilege_roles.sql"
]

test('standalone additive canary preparation leaves existing roles, functions, policies, grants and data unchanged', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create role supabase_auth_admin nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb, banned_until timestamptz, deleted_at timestamptz);
    create table auth.sessions (id uuid primary key, user_id uuid, not_after timestamptz, aal text, factor_id uuid);
    create table auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text);
    create table auth.refresh_tokens (session_id uuid references auth.sessions(id) on delete cascade);
    create table auth.mfa_amr_claims (session_id uuid references auth.sessions(id) on delete cascade);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    create function auth.jwt() returns jsonb language sql stable as
      'select nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb';
    grant usage on schema auth to anon, authenticated;
  `)

  for (const path of BASELINE) await db.exec(await readFile(path,'utf8'))
  const query=async (sql,args)=> (await db.query(sql,args)).rows
  const code=expected=>err=>err.code===expected
  const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0')
  const [owner,member,fake1,fake2,fake3]=[1,2,3,4,5].map(id)
  for (const [i,user] of [owner,member,fake1,fake2,fake3].entries()){
    const email=i<2?'normal'+i+'@fixture.invalid':'fake'+(i-1)+'@arnite-canary.invalid'
    await query('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)',[user,email,{display_name:i<2?'Normal '+i:'Fake '+(i-1)}])
    await query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[user])
  }
  await query("update public.arnite_profiles set role='owner' where id=$1",[owner])
  await query("insert into auth.mfa_factors values($1,$2,'totp','verified')",[id(91),owner])
  const functions=()=>query(`select n.nspname s,p.proname n,pg_get_function_identity_arguments(p.oid) args,pg_get_functiondef(p.oid) definition,p.proacl::text acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','arnite_private','arnite_newsletter') and p.prokind='f'
      and p.proname not in ('prepare_canary_phase1','canary_phase1_status','arnite_account_control_status_for') order by 1,2,3`)
  const grants=()=>query(`select n.nspname s,c.relname n,c.relacl::text acl,c.relrowsecurity rls
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','arnite_private','arnite_newsletter') and c.relkind='r'
     and c.relname not in ('canary_phase1_config','canary_phase1_targets') order by 1,2`)
  const policies=()=>query("select * from pg_policies where schemaname in ('public','arnite_private','arnite_newsletter') order by schemaname,tablename,policyname")
  const profiles=()=>query('select id,email,display_name,role from public.arnite_profiles order by id')
  const before={functions:await functions(),grants:await grants(),policies:await policies(),profiles:await profiles()}
  const as=async(actor)=>{await db.exec('reset role; set role authenticated');await query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated',user_metadata:{role:'owner'}})])}
  await as(member)
  const memberBefore=await query('select id from public.arnite_profiles')
  await db.exec('reset role')
  await db.exec(await readFile('docs/rollouts/arnite-canary-phase1.sql','utf8'))
  assert.deepEqual(await functions(),before.functions)
  assert.deepEqual(await grants(),before.grants)
  assert.deepEqual(await policies(),before.policies)
  assert.deepEqual(await profiles(),before.profiles)
  assert.deepEqual(await query('select * from arnite_private.canary_phase1_config'),[])
  assert.deepEqual(await query('select * from arnite_private.canary_phase1_targets'),[])
  assert.equal((await query("select to_regprocedure('public.arnite_restrict_account(uuid,text,integer)') is not null as exposed"))[0].exposed,false)
  assert.equal((await query("select to_regprocedure('public.arnite_account_access_token_hook(jsonb)') is not null as exposed"))[0].exposed,false)
  const status=async()=> (await query('select public.arnite_account_control_status_for($1::uuid[]) status',[[fake1,fake2,fake3]]))[0].status
  const prepare=targets=>query('select arnite_private.prepare_canary_phase1($1,$2::uuid[])',[owner,targets])
  await as(member)
  assert.deepEqual(await query('select id from public.arnite_profiles'),memberBefore)
  await assert.rejects(status(),code('42501'))
  await assert.rejects(prepare([fake1,fake2,fake3]),code('42501'))
  await as(owner)
  assert.deepEqual(await status(),{enabled:false,prepared:false})
  await assert.rejects(prepare([fake1,fake2,fake3]),code('42501'))
  await db.exec('reset role')
  await assert.rejects(prepare([owner,fake2,fake3]),code('42501'))
  await assert.rejects(prepare([fake1,fake1,fake3]),code('42501'))
  await assert.rejects(prepare([member,fake2,fake3]),code('42501'))
  await prepare([fake1,fake2,fake3])
  assert.deepEqual(await profiles(),before.profiles)
  await assert.rejects(query('update arnite_private.canary_phase1_config set enabled=true'),code('23514'))
  await as(owner)
  assert.deepEqual(await status(),{enabled:false,prepared:true})
  await as(member)
  assert.deepEqual(await query('select id from public.arnite_profiles'),memberBefore)
  await assert.rejects(status(),code('42501'))
  await db.exec('reset role')
})
