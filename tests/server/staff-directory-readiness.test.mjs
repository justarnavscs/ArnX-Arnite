import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
test('staff directory readiness and projected last sign-in date preserve role and restrictions',async()=>{
 const db=new PGlite()
 try {
 const ids=['owner','admin','co_owner','managing_director','viewer','moderator','commenter']
 const id=i=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')
 const sid=i=>'10000000-0000-4000-8000-'+String(i+1).padStart(12,'0')
 await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; create schema arnite_private; grant usage on schema arnite_private,auth to authenticated; create table auth.users(id uuid,email text,deleted_at timestamptz,email_confirmed_at timestamptz,is_anonymous boolean,banned_until timestamptz,last_sign_in_at timestamptz); create table auth.sessions(id uuid,user_id uuid,oauth_client_id uuid,not_after timestamptz); create table public.arnite_profiles(id uuid,email text,display_name text,created_at timestamptz,role text);")
 await db.exec("create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$; create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('sub',current_setting('test.uid',true),'role','authenticated','is_anonymous',false,'session_id',current_setting('test.sid',true))$$;")
 await db.exec("create function arnite_private.account_policy_allows_access() returns boolean language sql stable as $$select current_setting('test.policy',true)='yes'$$; create function arnite_private.canary_phase2_access() returns boolean language sql stable as $$select current_setting('test.canary',true)='yes'$$; create function arnite_private.coowner_live_proof(uuid,boolean) returns boolean language sql stable as $$select current_setting('test.mfa',true)='yes'$$; create function arnite_private.coowner_access() returns boolean language sql stable as $$select current_setting('test.role',true)='co_owner' and current_setting('test.mfa',true)='yes'$$; create function arnite_private.managing_director_access() returns boolean language sql stable as $$select current_setting('test.role',true)='managing_director' and current_setting('test.mfa',true)='yes'$$;")
 for(const [i,r] of ids.entries()){
   await db.query('insert into public.arnite_profiles values($1,$2,$3,now(),$4)',[id(i),'fake'+i+'@invalid.test',r,r])
   await db.query('insert into auth.users values($1,$2,null,now(),false,null,$3)',[id(i),'fake'+i+'@invalid.test',i===6?null:new Date(2026,0,i+1).toISOString()])
   await db.query('insert into auth.sessions values($1,$2,null,null)',[sid(i),id(i)])
 }
 await db.exec("alter table public.arnite_profiles enable row level security; grant select on public.arnite_profiles to authenticated; create policy own on public.arnite_profiles for select to authenticated using(id=auth.uid()); create policy staff on public.arnite_profiles for select to authenticated using(current_setting('test.role',true) in ('owner','admin')); create policy coowner on public.arnite_profiles for select to authenticated using(arnite_private.coowner_access()); create policy terms on public.arnite_profiles as restrictive for select to authenticated using(id=auth.uid() or arnite_private.account_policy_allows_access()); create policy restriction on public.arnite_profiles as restrictive for all to authenticated using(arnite_private.canary_phase2_access());")
 await db.exec(await readFile(new URL('../../supabase/proposals/arnite_staff_directory_readiness.sql',import.meta.url),'utf8'))
 const identity=(i,mfa='yes',policy='yes',canary='yes',session=sid(i))=>db.query("select set_config('test.uid',$1,false),set_config('test.sid',$2,false),set_config('test.role',$3,false),set_config('test.mfa',$4,false),set_config('test.policy',$5,false),set_config('test.canary',$6,false)",[id(i),session,ids[i],mfa,policy,canary])
 const ready=()=>db.query('select public.arnite_staff_directory_ready() as ready')
 const page=(filter='all',sort='newest',term='',field='auto',offset=0,limit=200)=>db.query('select * from public.arnite_staff_directory_page($1,$2,$3,$4,$5,$6)',[filter,sort,term,field,offset,limit])
 const count=async()=>Number((await db.query('select count(*) as c from public.arnite_profiles')).rows[0].c)
 await db.exec('set role authenticated')
 for(const i of [0,1,2,3]){await identity(i);assert.equal((await ready()).rows[0].ready,true);assert.equal((await page()).rows.length,ids.length)}
 for(const i of [4,5,6]){await identity(i);await assert.rejects(ready());await assert.rejects(page());assert.equal(await count(),1)}
 for(const i of [2,3]){
   await identity(i,'no');await assert.rejects(ready(),e=>e.code==='PT428');await assert.rejects(page());assert.equal(await count(),1)
   await identity(i,'yes','no');await assert.rejects(ready());assert.equal(await count(),1)
   await identity(i,'yes','yes','no');await assert.rejects(ready());assert.equal(await count(),0)
   await identity(i,'yes','yes','yes',sid(0));await assert.rejects(ready())
 }
 await identity(0,'no');await assert.rejects(page(),e=>e.code==='PT428'); await identity(3);assert.equal((await page()).rows.at(-1).last_sign_in_at,null);assert.equal((await page('all','newest','fake2@','email')).rows.length,1);assert.equal((await page('all','newest','','auto',1,2)).rows.length,2);await assert.rejects(page('all','nonsense'));await assert.rejects(db.query("update public.arnite_profiles set role='owner'"))
 await db.exec('reset role')
 for(const r of ['anon','service_role']) assert.equal((await db.query("select has_function_privilege($1,'public.arnite_staff_directory_ready()','EXECUTE') as allowed",[r])).rows[0].allowed,false)
 }finally{await db.close()}
})
