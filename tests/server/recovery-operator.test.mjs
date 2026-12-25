import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,OTHER,TARGET,OS,OF,CS,CF]=[1,2,3,4,5,6,7,8].map(id)
test('Recovery operator proposal needs private enable flag, pinned actor or live delegated authority, fresh native MFA and revocation',async t=>{
 const db=new PGlite();t.after(()=>db.close())
 await db.exec(`
 create role anon;create role authenticated;create role service_role;create schema auth;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean not null default false);
 create table auth.sessions(id uuid primary key,user_id uuid,aal text,not_after timestamptz,factor_id uuid,oauth_client_id uuid);
 create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
 create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''fixture.actor'',true),'''')::uuid';
 create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''fixture.claims'',true),''''),''{}'')::jsonb';
 grant usage on schema auth to anon,authenticated;
 `)
 const dir='supabase/migrations/'
 for(const f of (await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<='20261216163634_arnite_owner_notification_activity.sql').sort())await db.exec(await readFile(dir+f,'utf8'))
 await db.exec(await readFile(dir+'20261222004000_arnite_least_privilege_roles.sql','utf8'))
 const q=async(s,p)=>(await db.query(s,p)).rows
 for(const user of [OWNER,ADMIN,OTHER,TARGET]){
   await q('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)',[user,user+'@test.invalid',{display_name:'Fixture'}])
   await q("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[user])
 }
 await q("update public.arnite_profiles set role='owner' where id=$1",[OWNER]);await q("update public.arnite_profiles set role='admin' where id in ($1,$2)",[ADMIN,OTHER])
 for(const [u,s,f] of [[OWNER,OS,OF],[ADMIN,CS,CF]]){await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[f,u]);await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[s,u,f])}
 await db.exec('update arnite_private.account_policy_config set enforce_account_access=true')
 await db.exec(await readFile('supabase/proposals/arnite_coowner.sql','utf8'))
 const subject=async(actor=OWNER,sid=OS,extra={})=>{await db.exec('reset role');await q("select set_config('fixture.actor',$1,false),set_config('fixture.claims',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated',is_anonymous:false,aal:'aal2',session_id:sid,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}],...extra})]);await db.exec('set role authenticated')}
 const grant=(target=ADMIN,promote=true)=>q('select public.arnite_set_coowner($1,$2,$3)',[target,promote?'admin':'co_owner',promote])
 // Expose a test-only wrapper, not a production public RPC.
 await db.exec(await readFile('supabase/proposals/arnite_recovery_operator.sql','utf8'))
 await db.exec(await readFile('supabase/proposals/arnite_recovery_stage.sql','utf8'))
 await db.exec("create function public.fixture_stage(uuid,text) returns uuid language sql security definer set search_path='' as 'select arnite_private.request_isolated_rehearsal($1,$2)'; revoke all on function public.fixture_stage(uuid,text) from public,anon,service_role; grant execute on function public.fixture_stage(uuid,text) to authenticated")
 await db.exec("create function public.fixture_recovery_operator() returns uuid language sql security definer set search_path='' as 'select arnite_private.require_recovery_operator()'; revoke all on function public.fixture_recovery_operator() from public,anon,service_role; grant execute on function public.fixture_recovery_operator() to authenticated")
 const check=async()=> (await q('select public.fixture_recovery_operator() as actor'))[0].actor
 await subject();await assert.rejects(check(),e=>e.code==='42501')
 await db.exec('reset role');await db.exec('update arnite_private.recovery_operator_config set enabled=true')
 await subject();assert.equal(await check(),OWNER)
 await assert.rejects(q('select arnite_private.require_recovery_operator()'),e=>e.code==='42501')
 await subject(ADMIN,CS);await assert.rejects(check(),e=>e.code==='42501')
 await db.exec('reset role');await db.exec('update arnite_private.coowner_config set enabled=true')
 await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[id(21),ADMIN]);await subject();await grant()
 await subject(ADMIN,CS);assert.equal(await check(),ADMIN)
 await db.exec('reset role')
 const receipt=id(30),otherReceipt=id(31),staleReceipt=id(32),sha='a'.repeat(64)
 for(const receiptId of [receipt,otherReceipt,staleReceipt])await q("insert into arnite_private.recovery_stage_receipts values($1,'fixture_archive',$2,$2,'fixture_source','fixture_target',now())",[receiptId,sha])
 await q("update arnite_private.recovery_stage_receipts set verified_at=now()-interval '11 minutes' where receipt=$1",[staleReceipt])
 await subject(ADMIN,CS);const stage=(r=receipt,h=sha)=>q('select public.fixture_stage($1,$2) as receipt',[r,h]);await assert.rejects(stage(receipt,'b'.repeat(64)),e=>e.code==='42501');await assert.rejects(stage(staleReceipt),e=>e.code==='42501');assert.equal((await stage())[0].receipt,receipt);await assert.rejects(stage(),e=>e.code==='23505');await assert.rejects(q('select arnite_private.request_isolated_rehearsal($1,$2)',[otherReceipt,sha]),e=>e.code==='42501');await assert.rejects(q('select * from arnite_private.recovery_stage_receipts'),e=>e.code==='42501');await subject(OTHER,CS);await assert.rejects(stage(otherReceipt),e=>e.code==='42501');await subject();assert.equal((await stage(otherReceipt))[0].receipt,otherReceipt)
 for (const extra of [{aal:'aal1'},{amr:[]},{amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)-301}]},{session_id:OS},{is_anonymous:true},{client_id:id(20)}]) {
  await subject(ADMIN,CS,extra);await assert.rejects(check(),e=>e.code==='PT428')
 }
 await subject(OTHER,CS);await assert.rejects(check(),e=>e.code==='42501')
 await db.exec('reset role');await db.exec('update arnite_private.coowner_config set enabled=false')
 await subject(ADMIN,CS);await assert.rejects(check(),e=>e.code==='42501')
 await subject();assert.equal(await check(),OWNER)
 await grant(ADMIN,false)
 await subject(ADMIN,CS);await assert.rejects(check(),e=>e.code==='42501')
 await subject();await db.exec('reset role');await db.exec('update arnite_private.recovery_operator_config set enabled=false')
 await subject();await assert.rejects(check(),e=>e.code==='42501')
})
