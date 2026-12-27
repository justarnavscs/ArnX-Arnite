import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'40000000-0000-4000-8000-'+String(n).padStart(12,'0')
test('hierarchy and targeted stale session RLS fence, disposable PostgreSQL only',async t=>{
 const db=new PGlite();t.after(()=>db.close())
 const q=async(s,p)=>(await db.query(s,p)).rows
 await db.exec(`
 create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean not null default false);
 create table auth.sessions(id uuid primary key,user_id uuid,aal text,not_after timestamptz,factor_id uuid,oauth_client_id uuid);
 create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
 create table auth.refresh_tokens(id uuid primary key,session_id uuid references auth.sessions(id) on delete cascade);
 create table auth.mfa_amr_claims(id uuid primary key,session_id uuid references auth.sessions(id) on delete cascade);
 create table storage.objects(id uuid primary key);alter table storage.objects enable row level security;
 create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''fixture.actor'',true),'''')::uuid';
 create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''fixture.claims'',true),''''),''{}'')::jsonb';
 grant usage on schema auth to anon,authenticated;
 `)
 const dir='supabase/migrations/'
 for(const f of (await readdir(dir)).filter(f=>f.endsWith('.sql')&&f<='20261216163634_arnite_owner_notification_activity.sql').sort())await db.exec(await readFile(dir+f,'utf8'))
 await db.exec(await readFile(dir+'20261222004000_arnite_least_privilege_roles.sql','utf8'))
 for(const p of ['arnite-general-native-moderation.sql','arnite-general-native-promotion-guard.sql','arnite-staff-moderation.sql'])await db.exec(await readFile('docs/rollouts/'+p,'utf8'))
 const roles=['owner','co_owner','admin','managing_director','writer','moderator','viewer','commenter']
 await db.exec("alter table public.arnite_profiles drop constraint arnite_profiles_role_check;alter table public.arnite_profiles add constraint arnite_profiles_role_check check(role in ('owner','co_owner','admin','managing_director','writer','moderator','viewer','commenter'));create table arnite_private.coowner_config(singleton boolean primary key,creator uuid,enabled boolean);create table arnite_private.managing_director_config(singleton boolean primary key,creator uuid,enabled boolean)")
 for(let i=0;i<roles.length;i++){
  const u=id(i+1),sid=id(i+11),f=id(i+21)
  await q('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)',[u,u+'@fixture.invalid',{display_name:'Fixture'}])
  await q("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[u])
  await q('update public.arnite_profiles set role=$2 where id=$1',[u,roles[i]])
  await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[f,u])
  await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[sid,u,f])
 }
 await q('insert into arnite_private.coowner_config values(true,$1,true)',[id(1)])
 await q('insert into arnite_private.managing_director_config values(true,$1,true)',[id(1)])
 await q('select arnite_private.prepare_general_moderation($1)',[id(1)])
 await q('select arnite_private.activate_general_moderation($1)',[id(1)])
 const targets=roles.map((_,i)=>id(i+1)), status=(i)=>q('select public.arnite_staff_moderation_status($1,$2,$3::uuid[]) as x',[id(i),id(i+10),targets])
 await assert.rejects(status(1),e=>e.code==='42501')
 await db.exec('update arnite_private.staff_moderation_config set enabled=true')
 for(const [i,expected] of [[1,[2,3,4,5,6,7,8]],[2,[3,4,5,6,7,8]],[3,[7,8]],[4,[7,8]]]){
  assert.deepEqual((await status(i))[0].x.allowed_ids,expected.map(id))
 }
 const actor=id(1),session=id(11),proof=Math.floor(Date.now()/1000),target=id(3),request=id(31)
 const memberClaims=JSON.stringify({sub:target,role:'authenticated',aal:'aal2',session_id:id(13),is_anonymous:false})
 const subject=async()=>{await db.exec('reset role');await q("select set_config('fixture.actor',$1,false),set_config('fixture.claims',$2,false)",[target,memberClaims]);await db.exec('set role authenticated')}
 await subject();assert.equal((await q('select id from public.arnite_profiles')).length,8)
 await q("insert into public.arnite_posts(title,summary,body_html,published) values('Allowed','fixture','<p>allowed</p>',true)")
 await db.exec('reset role')
 const begin=()=>q("select public.arnite_staff_moderation_begin($1,$2,$3,$4,'banned',null,$5) x",[actor,session,proof,target,request])
 assert.equal((await begin())[0].x,'pending_restrict')
 await subject()
 assert.deepEqual(await q('select id from public.arnite_profiles'),[])
 await assert.rejects(q("insert into public.arnite_posts(title,summary,body_html,published) values('Denied','fixture','<p>denied</p>',true)"),e=>e.code==='42501')
 await assert.rejects(q("select public.arnite_set_role($1,'moderator')",[id(7)]),e=>e.code==='42501')
 await db.exec('reset role')
 await assert.rejects(q("update public.arnite_profiles set role='viewer' where id=$1",[target]),e=>e.code==='PT409')
 const native=(await q("update auth.users set banned_until=now()+interval '100 years' where id=$1 returning banned_until",[target]))[0].banned_until
 assert.equal((await q('select public.arnite_staff_moderation_finish($1,$2,$3,$4,$5,$6) x',[actor,session,proof,target,request,native]))[0].x,'banned')
 assert.equal((await q('select role from public.arnite_profiles where id=$1',[target]))[0].role,'admin')
 assert.deepEqual(await q('select id from auth.sessions where user_id=$1',[target]),[])
 await subject();assert.deepEqual(await q('select id from public.arnite_profiles'),[])
 await db.exec('reset role')
 const clear=id(32)
 await q("select public.arnite_staff_moderation_begin($1,$2,$3,$4,'cleared',null,$5)",[actor,session,proof,target,clear])
 await q('update auth.users set banned_until=null where id=$1',[target])
 await q('select public.arnite_staff_moderation_finish($1,$2,$3,$4,$5,null)',[actor,session,proof,target,clear])
 await subject();assert.deepEqual(await q('select id from public.arnite_profiles'),[])
 await db.exec('reset role')
 await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[id(33),target,id(23)])
 await subject();await db.exec('reset role');await q("select set_config('fixture.claims',$1,false)",[JSON.stringify({...JSON.parse(memberClaims),session_id:id(33)})]);await db.exec('set role authenticated')
 assert.equal((await q('select id from public.arnite_profiles')).length,8)
})
