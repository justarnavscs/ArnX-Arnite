import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { coownerPushProof, pushHandler } from '../../api/push.mjs'
const actor='00000000-0000-4000-8000-000000000001', sid='00000000-0000-4000-8000-000000000002', factor='00000000-0000-4000-8000-000000000003'
const request='00000000-0000-4000-8000-000000000004',other='00000000-0000-4000-8000-000000000005'
test('co-owner push accepts only fresh verified claims',()=>{
 const now=1800000000,claims={sub:actor,role:'authenticated',aud:'authenticated',aal:'aal2',is_anonymous:false,session_id:sid,exp:now+300,amr:[{method:'totp',timestamp:now}]}
 assert.deepEqual(coownerPushProof(claims,actor,now),{session_ref:sid,proof_at:now})
 for(const patch of [{sub:other},{role:'service_role'},{aal:'aal1'},{client_id:other},{is_anonymous:true},{exp:now-1},{session_id:'bogus'},{amr:[]},{amr:[{method:'totp',timestamp:now-301}]}]) assert.equal(coownerPushProof({...claims,...patch},actor,now),null)
})
test('co-owner push claims enforce live session, global budget, and actor-bound result',async()=>{
 const db=new PGlite()
 try{
 await db.exec("create schema auth;create schema arnite_private;create role anon;create role authenticated;create role service_role;create table arnite_private.coowner_config(singleton boolean,enabled boolean);insert into arnite_private.coowner_config values(true,true);create table public.arnite_profiles(id uuid,email text,role text);create table auth.users(id uuid,email text,deleted_at timestamptz,is_anonymous boolean,email_confirmed_at timestamptz,banned_until timestamptz);create table auth.sessions(id uuid,user_id uuid,factor_id uuid,aal text,oauth_client_id uuid,not_after timestamptz);create table auth.mfa_factors(id uuid,user_id uuid,status text,factor_type text);create table public.arnite_account_acknowledgments(user_id uuid,policy_version integer);create table arnite_private.account_policy_config(current_version integer);insert into arnite_private.account_policy_config values(1);create table arnite_private.push_broadcasts(id uuid primary key,created_at timestamptz default now());create table arnite_private.push_subscriptions(user_id uuid,endpoint text,p256dh text,auth_secret text,subscribed_at timestamptz);create table arnite_private.push_activity(request_id uuid,started_at timestamptz default now(),result_at timestamptz,attempted integer,accepted integer,expired integer,failed integer,cleanup_failures integer);create function public.arnite_canary_phase2_actor_allowed(uuid) returns boolean language sql as $$select true$$;")
 await db.query("insert into public.arnite_profiles values($1,'fake@invalid.test','co_owner')",[actor]);await db.query("insert into auth.users values($1,'fake@invalid.test',null,false,now(),null)",[actor]);await db.query("insert into auth.sessions values($1,$2,$3,'aal2',null,null)",[sid,actor,factor]);await db.query("insert into auth.mfa_factors values($1,$2,'verified','totp')",[factor,actor]);await db.query("insert into public.arnite_account_acknowledgments values($1,1)",[actor])
 await db.exec(await readFile(new URL('../../supabase/proposals/arnite_coowner_push_delegation.sql',import.meta.url),'utf8'))
 const now=Number((await db.query('select floor(extract(epoch from statement_timestamp())) as n')).rows[0].n)
 const claim=(a=actor,s=sid,p=now,r=request)=>db.query('select * from public.arnite_claim_coowner_push($1,$2,$3,$4)',[a,s,p,r])
 const record=(a=actor,r=request)=>db.query('select public.arnite_record_coowner_push($1,$2,0,0,0,0,0) as ok',[a,r])
 await db.exec('set role service_role')
 await assert.rejects(claim(actor,sid,now-301),e=>e.code==='PT428')
 await assert.rejects(claim(other));await assert.rejects(claim(actor,other))
 await db.exec('reset role');await db.query("update public.arnite_profiles set role='admin'");await db.exec('set role service_role');await assert.rejects(claim())
 await db.exec('reset role');await db.query("update public.arnite_profiles set role='co_owner'");await db.query("insert into arnite_private.push_broadcasts(id) values($1)",[other]);await db.exec('set role service_role');await assert.rejects(claim(),e=>e.code==='PT429')
 await db.exec('reset role');await db.exec("delete from arnite_private.push_broadcasts");await db.exec('set role service_role');assert.equal((await claim()).rows.length,0);await assert.rejects(claim(),e=>e.code==='PT409')
 await db.exec('reset role');await db.query('insert into arnite_private.push_activity(request_id) values($1)',[request]);await db.exec('set role service_role')
 await assert.rejects(record(other));assert.equal((await record()).rows[0].ok,true);assert.equal((await record()).rows[0].ok,false)
 await db.exec('reset role');for(const r of ['anon','authenticated']) assert.equal((await db.query("select has_function_privilege($1,'public.arnite_claim_coowner_push(uuid,uuid,bigint,uuid)','EXECUTE') a",[r])).rows[0].a,false)
 }finally{await db.close()}
})

test('delegated API has no route to delivery without both flags, a current Co-owner and fresh signed claims',async()=>{
 const now=Math.floor(Date.now()/1000)
 const claims={sub:actor,role:'authenticated',aud:'authenticated',aal:'aal2',is_anonymous:false,session_id:sid,exp:now+300,amr:[{method:'totp',timestamp:now}]}
 const run=async({role='co_owner',guard=true,enabled=true,proof=claims,allowed=true}={})=>{
  const calls=[]
  const backend={auth:{getUser:async()=>({data:{user:{id:actor}}}),getClaims:async(token)=>{assert.equal(token,'fixture-token');calls.push('claims');return {data:{claims:proof}}}},
   from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role}})})})}),
   rpc:async(name,input)=>{calls.push({name,input});if(name==='arnite_canary_phase2_actor_allowed')return {data:allowed};if(name==='arnite_claim_coowner_push'||name==='arnite_claim_push_broadcast')return {data:[]};return {data:true}}
  }
  const req={method:'POST',headers:{origin:'https://www.arnite.me','content-type':'application/json',authorization:'Bearer fixture-token'},body:{action:'broadcast',requestId:request,kind:'update',title:'Synthetic fixture',body:'Never deliver this fixture'}}
  const out={};const res={setHeader(){},status(n){out.status=n;return this},json(value){out.value=value}}
  await pushHandler({backend,settings:{origin:'https://www.arnite.me',vapid:{}},delivery:()=>{throw Error('No network delivery allowed')},canaryGuard:guard,delegatedPush:enabled})(req,res)
  return {out,calls}
 }
 for(const input of [{enabled:false},{guard:false},{role:'admin'},{role:'managing_director'},{role:'moderator'},{allowed:false},{proof:{...claims,aal:'aal1'}},{proof:{...claims,sub:other}},{proof:{...claims,amr:[]}}]){
  const x=await run(input);assert.equal(x.out.status,403);assert.equal(x.calls.some(c=>c.name?.includes('claim')),false)
 }
 const ok=await run();assert.equal(ok.out.status,200);assert.equal(ok.out.value.attempted,0)
 assert.ok(ok.calls.some(c=>c.name==='arnite_claim_coowner_push'&&c.input.actor===actor&&c.input.request_id===request&&c.input.session_ref===sid&&c.input.proof_at===now))
 assert.ok(ok.calls.some(c=>c.name==='arnite_record_coowner_push'&&c.input.actor===actor&&c.input.request_id===request))
 const own=await run({role:'owner',enabled:false});assert.equal(own.out.status,200);assert.ok(own.calls.some(c=>c.name==='arnite_claim_push_broadcast'));assert.equal(own.calls.includes('claims'),false)
})
