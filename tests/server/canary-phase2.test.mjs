import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { pushHandler } from '../../api/push.mjs'
import { createCanaryPhase2Handler } from '../fixtures/canary-phase2-handler.mjs'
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
test('isolated canary-only native-ban adapter + additive RLS tests; no production endpoint',async t=>{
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
    create table auth.audit_log_entries (id uuid primary key, instance_id uuid, payload jsonb, created_at timestamptz);
    create table auth.refresh_tokens (session_id uuid references auth.sessions(id) on delete cascade);
    create table auth.mfa_amr_claims (session_id uuid references auth.sessions(id) on delete cascade);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    create function auth.jwt() returns jsonb language sql stable as
      'select nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb';
    grant usage on schema auth to anon, authenticated;
  `)

  for(const path of BASELINE)await db.exec(await readFile(path,'utf8'))
  const q=async(sql,args)=>(await db.query(sql,args)).rows
  const id=n=>'20000000-0000-4000-8000-'+String(n).padStart(12,'0')
  const [owner,fake1,fake2,fake3,normal]=[1,2,3,4,5].map(id)
  const people=[owner,fake1,fake2,fake3,normal],session=x=>id(10+Number(x.slice(-2))),factor=x=>id(20+Number(x.slice(-2)))
  const now=Math.floor(Date.now()/1000)
  async function addSession(who,sid=session(who)){
    await q("insert into auth.sessions values($1,$2,null,'aal2',$3)",[sid,who,factor(who)])
    await q('insert into auth.refresh_tokens values($1)',[sid])
    await q('insert into auth.mfa_amr_claims values($1)',[sid])
  }
  for(const [i,who] of people.entries()){
    const email=i>0&&i<4?'fake'+i+'@arnite-canary.invalid':'normal'+i+'@fixture.invalid'
    await q('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)',[who,email,{display_name:i>0&&i<4?'Fake '+i:'Normal '+i}])
    await q("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[who])
    await q("insert into auth.mfa_factors values($1,$2,'totp','verified')",[factor(who),who])
    await addSession(who)
  }
  await q("update public.arnite_profiles set role='owner' where id=$1",[owner])
  await q("insert into public.arnite_posts(title,summary,body_html,published) values('Public','Summary','Body',true)")
  const postId=(await q('select id from public.arnite_posts'))[0].id
  const policies=()=>q("select * from pg_policies where schemaname in ('public','arnite_private','arnite_newsletter') and policyname not like 'arnite_phase2_canary_%' order by schemaname,tablename,policyname")
  const funcs=()=>q(`select n.nspname s,p.proname n,pg_get_function_identity_arguments(p.oid) args,pg_get_functiondef(p.oid) definition,p.proacl::text acl from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','arnite_private','arnite_newsletter') and p.prokind='f' and p.proname not like '%canary%' and p.proname<>'arnite_account_control_status_for' and not (n.nspname='public' and p.proname='arnite_security_activity') order by 1,2,3`)
  const wrapperAcl=()=>q("select p.proacl::text acl,p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='arnite_security_activity'")
  const oldPol=await policies(),oldFuncs=await funcs(),oldWrapper=await wrapperAcl()
  await db.exec(await readFile('docs/rollouts/arnite-canary-phase1.sql','utf8'))
  await db.exec(await readFile('docs/rollouts/arnite-canary-phase2.sql','utf8'))
  await db.exec(await readFile('docs/rollouts/arnite-canary-phase2-integration.sql','utf8'))
  await db.exec(await readFile('docs/rollouts/arnite-canary-phase2-confirmation.sql','utf8'))
  assert.deepEqual(await policies(),oldPol)
  assert.deepEqual(await funcs(),oldFuncs)
  assert.deepEqual(await wrapperAcl(),oldWrapper)
  assert.equal((await q("select to_regprocedure('public.arnite_account_access_token_hook(jsonb)') is null as nohook"))[0].nohook,true)
  await q('select arnite_private.prepare_canary_phase1($1,$2::uuid[])',[owner,[fake1,fake2,fake3]])
  const as=async(who,sid=session(who))=>{await db.exec('reset role; set role authenticated');await q("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[who,JSON.stringify({sub:who,role:'authenticated',session_id:sid,aal:'aal2',amr:[{method:'totp',timestamp:now}]})])}
  await as(normal)
  const normalBefore=await q('select id from public.arnite_profiles')
  assert.deepEqual(normalBefore,[{id:normal}])
  await db.exec('reset role')
  const map=new Map([['owner-token',owner],['member-token',fake1],['normal-token',normal],['aal1-token',owner]])
  let failProvider=false,providerCalls=0
  const backend={
    auth:{
      getUser:async token=>({data:{user:{id:map.get(token)}}}),
      getClaims:async token=>({data:{claims:{sub:map.get(token),role:'authenticated',session_id:session(map.get(token)),aal:token==='aal1-token'?'aal1':'aal2',amr:[{method:'totp',timestamp:now}]}}}),
      admin:{updateUserById:async(target,input)=>{
        providerCalls++
        if(failProvider)return {error:{code:'provider_failed'}}
        await db.exec('reset role')
        const until=input.ban_duration==='none'?null:new Date(Date.now()+Number(input.ban_duration.slice(0,-1))*3600000).toISOString()
        await q('update auth.users set banned_until=$2 where id=$1',[target,until])
        return {data:{user:{id:target,banned_until:until}}}
      }}
    },
    rpc:async(name,a)=>{
      await db.exec('reset role; set role service_role')
      try{
        const args=name.endsWith('_begin')?[a.actor,a.session_ref,a.proof,a.target,a.action,a.hours,a.request_id]:name.endsWith('_verify_confirmation')?[a.actor,a.session_ref,a.proof,a.target,a.request_id,a.operation]:[a.actor,a.session_ref,a.proof,a.target,a.request_id,a.provider_banned_until]
        const rows=await q('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as value',args)
        return {data:rows[0].value}
      }catch(e){return {error:{code:e.code}}}finally{await db.exec('reset role')}
    }
  }
  const handler=createCanaryPhase2Handler({backend,origin:'https://fixture.invalid',now:()=>now})
  let seq=100
  const invoke=(token,target,action,hours=null,origin='https://fixture.invalid')=>handler(new Request(origin+'/moderation',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({target,action,hours,requestId:id(seq++)})}))
  assert.equal((await invoke('owner-token',fake1,'banned')).status,503)
  assert.equal(providerCalls,0)
  await q('select arnite_private.activate_canary_phase2($1)',[owner])
  const status=await q('select public.arnite_canary_phase2_confirmed_status($1,$2,$3::uuid[]) as s',[owner,session(owner),[fake1,normal,owner]])
  assert.deepEqual(status[0].s.allowed_ids,[fake1])
  await assert.rejects(q('select public.arnite_canary_phase2_confirmed_status($1,$2,$3::uuid[])',[normal,session(normal),[fake1]]))
  await assert.rejects(q('select public.arnite_canary_phase2_confirmed_status($1,$2,$3::uuid[])',[owner,session(normal),[fake1]]))
  assert.equal((await invoke('aal1-token',fake1,'banned')).status,428)
  assert.equal((await invoke('member-token',fake2,'banned')).status,403)
  assert.equal((await invoke('owner-token',normal,'banned')).status,403)
  assert.equal((await invoke('owner-token',owner,'banned')).status,403)
  assert.equal((await invoke('owner-token',fake1,'suspended',1,'https://elsewhere.invalid')).status,403)
  assert.equal((await invoke('owner-token',fake1,'suspended',721)).status,400)
  assert.equal((await invoke('owner-token',fake1,'suspended',0)).status,400)
  assert.equal(providerCalls,0)
  assert.equal((await invoke('owner-token',fake1,'suspended',24)).status,200)
  const original=(await q('select expires_at from arnite_private.canary_phase2_state where account_id=$1',[fake1]))[0].expires_at
  assert.equal((await invoke('owner-token',fake1,'suspended',3)).status,200)
  const shortened=(await q('select expires_at from arnite_private.canary_phase2_state where account_id=$1',[fake1]))[0].expires_at
  assert.ok(new Date(shortened)<new Date(original))
  await as(fake1)
  assert.deepEqual(await q('select id from public.arnite_profiles'),[])
  assert.deepEqual(await q('select title from public.arnite_posts'),[])
  await assert.rejects(q('select public.arnite_security_activity($1,false)',[fake1]),e=>e.code==='42501')
  await assert.rejects(q("insert into public.arnite_comments(post_id,body) values($1,'test')",[postId]),e=>e.code==='42501')
  await db.exec('reset role')
  assert.deepEqual(await q('select * from auth.sessions where user_id=$1',[fake1]),[])
  assert.equal((await invoke('owner-token',fake1,'cleared')).status,200)
  await as(fake1)
  assert.deepEqual(await q('select id from public.arnite_profiles'),[])
  await db.exec('reset role')
  const fresh=id(90)
  await addSession(fake1,fresh)
  await as(fake1,fresh)
  assert.deepEqual(await q('select id from public.arnite_profiles'),[{id:fake1}])
  await db.exec('reset role')
  assert.equal((await invoke('owner-token',fake2,'banned')).status,200)
  assert.equal((await invoke('owner-token',fake2,'cleared')).status,200)
  failProvider=true
  assert.equal((await invoke('owner-token',fake3,'banned')).status,503)
  await as(fake3)
  assert.deepEqual(await q('select id from public.arnite_profiles'),[])
  await db.exec('reset role')
  const pendingFresh=id(92)
  await addSession(fake3,pendingFresh)
  await as(fake3,pendingFresh)
  await assert.rejects(q('select public.arnite_security_activity($1,false)',[fake3]),e=>e.code==='42501')
  await db.exec('reset role; set role service_role')
  assert.equal((await q('select public.arnite_canary_phase2_actor_allowed($1) allowed',[fake3]))[0].allowed,false)
  assert.equal((await q('select public.arnite_canary_phase2_actor_allowed($1) allowed',[normal]))[0].allowed,true)
  await db.exec('reset role')
  await as(normal)
  assert.deepEqual(await q('select id from public.arnite_profiles'),normalBefore)
  await db.exec('reset role')
  assert.equal((await q("select status from arnite_private.canary_phase2_state where account_id=$1",[fake3]))[0].status,'pending_restrict')
  assert.equal((await invoke('owner-token',fake3,'cleared')).status,409)
  assert.equal((await q('select count(*)::int as n from arnite_private.canary_phase2_state where account_id=$1',[normal]))[0].n,0)
  // A fresh Auth session minted during a provider outage still cannot use the service-backed push status route.
  const operations=[]
  const pushBackend={
    auth:{getUser:async token=>({data:{user:{id:token==='pending-canary'?fake3:normal}}})},
    rpc:async(name,args)=>{
      operations.push(name)
      if(name==='arnite_canary_phase2_actor_allowed'){
        await db.exec('reset role; set role service_role')
        try{return {data:(await q('select public.arnite_canary_phase2_actor_allowed($1) allowed',[args.actor]))[0].allowed}}
        finally{await db.exec('reset role')}
      }
      return {data:false}
    }
  }
  const invokePush=async(token,canaryGuard)=>{
    const reply={statusCode:0,setHeader(){},status(n){this.statusCode=n;return this},json(v){this.body=v;return this}}
    await pushHandler({backend:pushBackend,settings:{origin:'https://fixture.invalid'},canaryGuard})({method:'POST',headers:{origin:'https://fixture.invalid','content-type':'application/json',authorization:'Bearer '+token},body:{action:'status',endpoint:'https://fcm.googleapis.com/fcm/send/'+'a'.repeat(40)}},reply)
    return reply.statusCode
  }
  assert.equal(await invokePush('pending-canary',true),403)
  assert.deepEqual(operations,['arnite_canary_phase2_actor_allowed'])
  operations.length=0
  assert.equal(await invokePush('normal-member',true),200)
  assert.deepEqual(operations,['arnite_canary_phase2_actor_allowed','arnite_push_subscription'])
  operations.length=0
  assert.equal(await invokePush('normal-member',false),200)
  assert.deepEqual(operations,['arnite_push_subscription'])
})
