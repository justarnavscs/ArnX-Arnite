import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,OTHER,TARGET,OS,OF,CS,CF]=[1,2,3,4,5,6,7,8].map(id)
test('Private recovery quorum requires two enrolled independent native proofs before one-use consumption',async t=>{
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

 const secondSession=id(12),secondFactor=id(13),request=id(14),request2=id(15)
 await db.exec(await readFile('supabase/proposals/arnite_owner_recovery_quorum.sql','utf8'))
 await db.exec('update arnite_private.coowner_config set enabled=true')
 for(const [uid,fid] of [[ADMIN,id(21)],[OTHER,secondFactor],[OTHER,id(22)]]){
 await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[fid,uid])
 }
 await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '3 days',$3)",[secondSession,OTHER,secondFactor])
 await subject();await grant(ADMIN);await grant(OTHER)
 await assert.rejects(q('select arnite_private.recovery_set_contacts($1,$2)',[ADMIN,OTHER]),e=>e.code==='42501')
 // Fixture-only invoker: public functions will not be installed by this proposal.
 await db.exec('reset role')
 await db.exec('update arnite_private.owner_recovery_roster set enabled=true')
 for (const [name,args,ret,call] of [
 ['set_contacts','a uuid,b uuid','void','a,b'],
 ['accept_contact','a bigint','void','a'],
 ['approve','a uuid','void','a'],
 ['cancel','a uuid','void','a'],
 ]) await db.exec(`create function public.fixture_${name}(${args}) returns ${ret} language sql security definer set search_path='' as 'select arnite_private.recovery_${name}(${call})'; revoke all on function public.fixture_${name}(${args.replace(/\b[a-b] /g,'')}) from public,anon,service_role; grant execute on function public.fixture_${name}(${args.replace(/\b[a-b] /g,'')}) to authenticated`)
 await subject(ADMIN,CS)
 await assert.rejects(q('select public.fixture_set_contacts($1,$2)',[ADMIN,OTHER]),e=>e.code==='42501')
 await subject()
 await assert.rejects(q('select public.fixture_set_contacts($1,$2)',[ADMIN,ADMIN]),e=>e.code==='22023')
 await q('select public.fixture_set_contacts($1,$2)',[ADMIN,OTHER])
 await subject(ADMIN,CS)
 await assert.rejects(q('select public.fixture_accept_contact(0)'),e=>e.code==='42501')
 await q('select public.fixture_accept_contact(1)')
 await db.exec('reset role')
 await q('insert into arnite_private.owner_recovery_proofs values($1,$2,now()+interval \'3 days\',false)',[request,OWNER])
 await assert.rejects(q('select arnite_private.recovery_begin($1)',[request]),e=>e.code==='42501')
 await subject(OTHER,secondSession);await q('select public.fixture_accept_contact(1)')
 await db.exec('reset role');await q('select arnite_private.recovery_begin($1)',[request])
 await subject();await assert.rejects(q('select public.fixture_approve($1)',[request]),e=>e.code==='42501')
 await subject(ADMIN,CS,{aal:'aal1'});await assert.rejects(q('select public.fixture_approve($1)',[request]),e=>e.code==='PT428')
 await subject(ADMIN,CS);await q('select public.fixture_approve($1)',[request])
 await assert.rejects(q('select public.fixture_approve($1)',[request]),e=>e.code==='23505')
 await db.exec('reset role');await assert.rejects(q('select arnite_private.recovery_consume($1)',[request]),e=>e.code==='42501')
 // Once the delay has passed, one approval is still insufficient.
 await q("update arnite_private.owner_recovery_requests set ready_at=now()-interval '1 second' where request_id=$1",[request])
 await assert.rejects(q('select arnite_private.recovery_consume($1)',[request]),e=>e.code==='42501')
 await q("update arnite_private.owner_recovery_requests set ready_at=now()+interval '24 hours' where request_id=$1",[request])
 await subject(OTHER,secondSession);await q('select public.fixture_approve($1)',[request])
 await db.exec('reset role');await assert.rejects(q('select arnite_private.recovery_consume($1)',[request]),e=>e.code==='42501')
 await q("update arnite_private.owner_recovery_requests set ready_at=now()-interval '1 second' where request_id=$1",[request])
 assert.equal((await q('select arnite_private.recovery_consume($1) as actor',[request]))[0].actor,OWNER)
 await assert.rejects(q('select arnite_private.recovery_consume($1)',[request]),e=>e.code==='42501')
 await q('insert into arnite_private.owner_recovery_proofs values($1,$2,now()+interval \'3 days\',false)',[request2,OWNER])
 await q('select arnite_private.recovery_begin($1)',[request2])
 await subject(ADMIN,CS);await q('select public.fixture_approve($1)',[request2])
 await subject(OTHER,secondSession);await q('select public.fixture_approve($1)',[request2])
 await db.exec('reset role');await q("update arnite_private.owner_recovery_requests set ready_at=now()-interval '1 second' where request_id=$1",[request2])
 await q("update auth.sessions set not_after=now()-interval '1 minute' where id=$1",[secondSession])
 await assert.rejects(q('select arnite_private.recovery_consume($1)',[request2]),e=>e.code==='42501')
 await q("update auth.sessions set not_after=now()+interval '1 hour' where id=$1",[secondSession])
 await subject();await grant(ADMIN,false);await grant(ADMIN,true)
 await db.exec('reset role');await q("update arnite_private.owner_recovery_requests set ready_at=now()-interval '1 second' where request_id=$1",[request2])
 await assert.rejects(q('select arnite_private.recovery_consume($1)',[request2]),e=>e.code==='42501')
 await subject();await q('select public.fixture_cancel($1)',[request2])
 await db.exec('reset role')
 assert.equal((await q('select status from arnite_private.owner_recovery_requests where request_id=$1',[request2]))[0].status,'cancelled')
 assert.equal((await q("select count(*)::int as n from arnite_private.owner_recovery_audit where event='contact_approved'"))[0].n,4)
 assert.equal((await q("select count(*)::int as n from arnite_private.owner_recovery_audit where event='request_consumed' and request_id=$1",[request]))[0].n,1)
 await assert.rejects(q('update arnite_private.owner_recovery_audit set event=event'),e=>e.code==='42501')
 await assert.rejects(q('delete from arnite_private.owner_recovery_audit'),e=>e.code==='42501')
 await assert.rejects(q('truncate arnite_private.owner_recovery_audit'),e=>e.code==='42501')
 await subject();await assert.rejects(q('select * from arnite_private.owner_recovery_audit'),e=>e.code==='42501')
})
