import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
const sqlFile=name=>readFileSync(new URL('../../docs/rollouts/'+name,import.meta.url),'utf8')
const one='00000000-0000-4000-8000-000000000001', two='00000000-0000-4000-8000-000000000002'
const sid1='10000000-0000-4000-8000-000000000001',sid2='10000000-0000-4000-8000-000000000002',lease='20000000-0000-4000-8000-000000000001'

test('v3 enforces 1800 distinct active reservations and 900 MB across all lifecycle objects, preserves prior bytes and ACL',async()=>{
 const db=new PGlite(),run=(q,p)=>db.query(q,p)
 const op=async(a,s,x,c=null)=>(await run('select public.arnite_avatar_operation($1,$2,$3,$4) obj',[a,s,x,c])).rows[0].obj
 const aggregate=async()=>(await run("select count(distinct owner_id) filter(where state in ('ready','pending'))::int active, sum(storage_reserved_bytes)::bigint bytes, count(*)::int refs from arnite_private.avatar_files")).rows[0]
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
  create schema auth;create schema arnite_private;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
  create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz,oauth_client_id uuid);
  create table public.arnite_profiles(id uuid primary key,email text);
  create table public.arnite_account_acknowledgments(user_id uuid,policy_version text);
  create table arnite_private.account_policy_config(current_version text);
  insert into arnite_private.account_policy_config values('fixture');
  create table arnite_private.general_moderation_targets(account_id uuid,status text,expires_at timestamptz);
  create table arnite_private.write_limits(user_id uuid,action text,window_start timestamptz,request_count integer,primary key(user_id,action));`)
  await db.exec(sqlFile('arnite-avatar-storage.sql'));await db.exec(sqlFile('arnite-avatar-budget-v2.sql'))
  for (const [a,s] of [[one,sid1],[two,sid2]]){
   await run('insert into public.arnite_profiles values($1,$2)',[a,a+'@fixture.test'])
   await run('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[a,a+'@fixture.test'])
   await run('insert into auth.sessions(id,user_id) values($1,$2)',[s,a])
   await run("insert into public.arnite_account_acknowledgments values($1,'fixture')",[a])
  }
  await db.exec("insert into public.arnite_profiles(id) select md5('synthetic-owner-'||g)::uuid from generate_series(1,1799) g;insert into arnite_private.avatar_files(owner_id,state) select id,'ready' from public.arnite_profiles where email is null")
  const acl=async()=>(await run("select proacl::text acl,proowner,prosecdef,proconfig from pg_proc where oid='public.arnite_avatar_operation(uuid,uuid,text,uuid)'::regprocedure")).rows[0]
  const before=await acl()
  await db.exec(sqlFile('arnite-avatar-capacity-v3.sql'))
  assert.deepEqual(await acl(),before)
  assert.deepEqual(await aggregate(),{active:1799,bytes:89950000,refs:1799})
  await assert.rejects(db.exec(sqlFile('arnite-avatar-capacity-v3.sql')),/does not match current operation body/)
  await db.exec('rollback')
  // Both promise calls see admission rules. PGlite serializes one connection;
  // native concurrent transactions are additionally justified by the unchanged
  // global advisory lock and the shared singleton quota-row lock.
  const requests=[[one,sid1],[two,sid2]]
  const results=await Promise.allSettled(requests.map(([a,s])=>op(a,s,'start')))
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const j=results.findIndex(r=>r.status==='fulfilled'),k=1-j,first=results[j].value
  assert.equal(first.reservedBytes,500000);assert.equal(results[k].reason.code,'PT429')
  assert.deepEqual(await aggregate(),{active:1800,bytes:90450000,refs:1800})
  await op(...requests[j],'cancel',first.object)
  assert.deepEqual(await aggregate(),{active:1799,bytes:90450000,refs:1800})
  const second=await op(...requests[k],'start');await op(...requests[k],'finish',second.object)
  const replacement=await op(...requests[k],'start');await op(...requests[k],'finish',replacement.object)
  assert.equal((await aggregate()).active,1800)
  // Synthetic boundary fixture: a full 900 MB reservation including retired
  // objects must block new storage regardless of remaining object slots.
  await run('delete from arnite_private.avatar_files where owner_id is distinct from $1',[requests[k][0]])
  await run('delete from arnite_private.avatar_files where object_id<>$1',[replacement.object])
  await db.exec("insert into arnite_private.avatar_files(state,cleanup_after,storage_reserved_bytes) select 'retired',now()-interval '1 hour',500000 from generate_series(1,1799)")
  assert.deepEqual(await aggregate(),{active:1,bytes:900000000,refs:1800})
  await assert.rejects(op(...requests[k],'start'),{code:'PT429',message:'Photo capacity reached'})
  await op(...requests[k],'remove')
  assert.equal((await aggregate()).bytes,900000000)
  await assert.rejects(op(...requests[k],'start'),{code:'PT429',message:'Photo capacity reached'})
  const claim=(await run("select public.arnite_avatar_cleanup('claim',$1,$2) obj",[replacement.object,lease])).rows
  assert.equal(claim[0].obj,replacement.object)
  assert.equal((await run("select public.arnite_avatar_cleanup('ack',$1,$2) obj",[replacement.object,lease])).rows.length,1)
  assert.equal((await aggregate()).bytes,899500000)
  const final=await op(...requests[k],'start');assert.equal(final.reservedBytes,500000);assert.equal((await aggregate()).bytes,900000000)
 }finally{await db.close()}
})
