import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const uuid = n => '31000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,COOWNER,IMPOSTOR,OS,OF,AS,AF,CS,CF,IS,IF]=Array.from({length:12},(_,i)=>uuid(i+1))

test('private traffic snapshot is bounded, newest-only, pinned-owner/live-MFA read, and operator-only write', async t=>{
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema arnite_private;
    grant usage on schema auth,arnite_private to authenticated;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean not null default false);
    create table auth.sessions(id uuid primary key,user_id uuid,aal text,not_after timestamptz,factor_id uuid,oauth_client_id uuid);
    create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
    create table public.arnite_profiles(id uuid primary key,email text,role text);
    create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''fixture.claims'',true),''''),''{}'')::jsonb';
    create function auth.uid() returns uuid language sql stable as 'select (auth.jwt()->>''sub'')::uuid';
    create function arnite_private.account_policy_allows_access() returns boolean language sql stable as 'select auth.jwt()->>''ack'' = ''true''';
  `)
  const q=async(sql,params)=>(await db.query(sql,params)).rows
  for (const [user,role,sid,factor] of [[OWNER,'owner',OS,OF],[ADMIN,'admin',AS,AF],[COOWNER,'co_owner',CS,CF],[IMPOSTOR,'admin',IS,IF]]){
    const mail=user+'@fixture.invalid'
    await q("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",[user,mail])
    await q("insert into public.arnite_profiles values($1,$2,$3)",[user,mail,role])
    await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[factor,user])
    await q("insert into auth.sessions(id,user_id,aal,factor_id) values($1,$2,'aal2',$3)",[sid,user,factor])
  }
  // Use actual installed proposal's original-owner pin/live-session functions.
  const coowner=await readFile('supabase/proposals/arnite_coowner.sql','utf8')
  await db.exec(coowner.split('-- Phase 2:')[0])
  await db.exec(await readFile('supabase/proposals/arnite_owner_traffic_snapshot.sql','utf8'))
  const roleSql='public.arnite_owner_traffic_snapshot()'
  const writer='arnite_private.record_traffic_analytics_snapshot(timestamptz,integer,integer)'
  for(const role of ['anon','service_role']){
    const privileges=(await q('select has_function_privilege($1,$2,\'EXECUTE\') as can_read,has_function_privilege($1,$3,\'EXECUTE\') as can_write',[role,roleSql,writer]))[0]
    assert.deepEqual(privileges,{can_read:false,can_write:false})
  }
  assert.equal((await q("select has_function_privilege('authenticated',$1,'EXECUTE') as can_write",[writer]))[0].can_write,false)
  const read=async()=> (await q('select public.arnite_owner_traffic_snapshot() as data'))[0].data
  const become=async(user,sid,extra={})=>{
    await db.exec('reset role; set role authenticated;')
    await q("select set_config('fixture.claims',$1,false)",[JSON.stringify({sub:user,session_id:sid,role:'authenticated',aal:'aal2',is_anonymous:false,ack:true,...extra})])
  }
  const operator=async()=>db.exec('reset role;')
  const write=async(at,p,v)=>(await q('select arnite_private.record_traffic_analytics_snapshot($1,$2,$3) as written',[at,p,v]))[0].written

  await become(OWNER,OS)
  assert.deepEqual(await read(),{enabled:false})
  await assert.rejects(()=>q('select * from arnite_private.traffic_analytics_snapshot'))
  await assert.rejects(()=>write(new Date().toISOString(),100,20))
  await operator()
  const t0=Date.now()-3000
  assert.equal(await write(new Date(t0).toISOString(),0,0),false)
  await db.exec('update arnite_private.traffic_analytics_snapshot set enabled=true')
  await become(OWNER,OS)
  assert.deepEqual(await read(),{enabled:true,window_days:7,environment:'production',observed_at:null,pageviews:null,visitors:null})
  await operator()
  assert.equal(await write(new Date(t0).toISOString(),0,0),true)
  await become(OWNER,OS)
  const zero=await read()
  assert.equal(zero.pageviews,0)
  assert.equal(zero.visitors,0)
  assert.equal(new Date(zero.observed_at).getTime(),t0)
  await operator()
  const t1=t0+1000
  assert.equal(await write(new Date(t1).toISOString(),1234,56),true)
  assert.equal(await write(new Date(t0).toISOString(),9,1),false)
  assert.equal(await write(new Date(t1).toISOString(),99,1),false)
  for(const [at,p,v] of [[new Date(Date.now()-1000000).toISOString(),1,1],[new Date(Date.now()+60000).toISOString(),1,1],[new Date().toISOString(),-1,0],[new Date().toISOString(),1,2],[new Date().toISOString(),1000000001,1],[null,1,1],[new Date().toISOString(),null,1]]){
    await assert.rejects(()=>write(at,p,v))
  }
  await become(OWNER,OS)
  assert.equal((await read()).pageviews,1234)
  assert.equal((await read()).visitors,56)
  for (const [user,sid] of [[ADMIN,AS],[COOWNER,CS]]){
    await become(user,sid)
    await assert.rejects(()=>read(),error=>error.code==='42501')
  }
  await operator()
  await q("update public.arnite_profiles set role='managing_director' where id=$1",[COOWNER])
  await become(COOWNER,CS)
  await assert.rejects(()=>read(),error=>error.code==='42501')
  // Even a role-only impostor cannot read the original owner's snapshot.
  await operator()
  await q("update public.arnite_profiles set role='owner' where id=$1",[IMPOSTOR])
  await become(IMPOSTOR,IS)
  await assert.rejects(()=>read(),error=>error.code==='42501')
  await become(OWNER,OS,{ack:false})
  await assert.rejects(()=>read())
  await become(OWNER,OS,{aal:'aal1'})
  await assert.rejects(()=>read(),/Verify an active owner authenticator/)
  await become(OWNER,OS,{is_anonymous:true})
  await assert.rejects(()=>read())
  await operator()
  await q("delete from auth.sessions where id=$1",[OS])
  await become(OWNER,OS)
  await assert.rejects(()=>read(),/Verify an active owner authenticator/)
})
