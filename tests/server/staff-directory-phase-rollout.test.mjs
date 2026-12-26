import test from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
test('two-phase directory ACL: Boolean readiness first, separate page grant, revocable page access',async()=>{
 const db=new PGlite()
 const roles=['owner','admin','co_owner','managing_director','viewer','moderator','commenter']
 const id=i=>'10000000-0000-4000-8000-'+String(i).padStart(12,'0')
 const sid=i=>'20000000-0000-4000-8000-'+String(i).padStart(12,'0')
 const factor=i=>'30000000-0000-4000-8000-'+String(i).padStart(12,'0')
 try{
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth; create schema arnite_private; grant usage on schema auth,arnite_private to authenticated;
 create table auth.users(id uuid primary key,email text,deleted_at timestamptz,email_confirmed_at timestamptz,is_anonymous boolean,banned_until timestamptz,last_sign_in_at timestamptz);
 create table auth.sessions(id uuid primary key,user_id uuid,factor_id uuid,aal text,oauth_client_id uuid,not_after timestamptz);
 create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
 create table public.arnite_profiles(id uuid primary key,email text,display_name text,created_at timestamptz,role text);
 create table arnite_private.account_policy_config(enforce_account_access boolean,current_version text);
 create table public.arnite_account_acknowledgments(user_id uuid,policy_version text);
 create table arnite_private.canary_phase1_targets(account_id uuid);
 create table arnite_private.canary_phase2_state(account_id uuid,status text,expires_at timestamptz);
 create table arnite_private.coowner_config(singleton boolean,enabled boolean);
 create table arnite_private.managing_director_config(singleton boolean,enabled boolean);
 insert into arnite_private.coowner_config values(true,true);
 insert into arnite_private.managing_director_config values(true,true);
 insert into arnite_private.account_policy_config values(true,'fixture-version');
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('sub',current_setting('test.uid',true),'role','authenticated','is_anonymous',false,'aal',current_setting('test.aal',true),'session_id',current_setting('test.sid',true))$$;
 `)
 // Native gate definitions mirror the installed functions; synthetic provider tables,
 // no JWT signing or native hosted GoTrue session provisioning is claimed.
 await db.exec("CREATE OR REPLACE FUNCTION arnite_private.account_policy_allows_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n  select (select auth.uid()) is not null and exists (\n    select 1 from arnite_private.account_policy_config c\n    where not c.enforce_account_access or exists (\n      select 1 from public.arnite_account_acknowledgments a\n      where a.user_id = (select auth.uid()) and a.policy_version = c.current_version\n    )\n  );\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.canary_phase2_access()\n RETURNS boolean\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\ndeclare actor uuid:=auth.uid(); rec arnite_private.canary_phase2_state%rowtype; claims jsonb:=auth.jwt(); sid text:=claims->>'session_id';\nbegin\n if actor is null or not exists(select 1 from arnite_private.canary_phase1_targets where account_id=actor) then return true; end if;\n select * into rec from arnite_private.canary_phase2_state where account_id=actor;\n if not found then return true; end if;\n if rec.status in ('pending_restrict','banned','pending_clear') or (rec.status='suspended' and rec.expires_at>statement_timestamp()) then return false; end if;\n if claims->>'sub' is distinct from actor::text or claims->>'role' is distinct from 'authenticated'\n   or claims->>'is_anonymous'='true' or claims->>'client_id' is not null\n   or sid is null or sid !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return false; end if;\n return exists(select 1 from auth.sessions s join auth.users u on u.id=s.user_id where s.id=sid::uuid and s.user_id=actor\n    and (s.not_after is null or s.not_after>statement_timestamp()) and u.email_confirmed_at is not null and u.deleted_at is null\n    and (u.banned_until is null or u.banned_until<=statement_timestamp()));\nend;\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.coowner_live_proof(actor uuid, fresh boolean)\n RETURNS boolean\n LANGUAGE plpgsql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\ndeclare claims jsonb:=auth.jwt(); sid text:=claims->>'session_id'; proof bigint;\n  now_seconds bigint:=floor(extract(epoch from statement_timestamp()))::bigint;\nbegin\n  if actor is null or actor is distinct from auth.uid() or claims->>'sub' is distinct from actor::text\n      or claims->>'role' is distinct from 'authenticated' or claims->>'aal' is distinct from 'aal2'\n      or claims->>'is_anonymous' is distinct from 'false' or claims->>'client_id' is not null\n      or sid is null or sid !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then return false; end if;\n  if fresh then\n    select max(case when jsonb_typeof(e.value->'timestamp')='number'\n      and e.value->>'timestamp' ~ '^[0-9]{1,10}$' then (e.value->>'timestamp')::bigint end) into proof\n    from jsonb_array_elements(case when jsonb_typeof(claims->'amr')='array' then claims->'amr' else '[]'::jsonb end) e\n    where e.value->>'method'='totp';\n    if proof is null or proof<now_seconds-300 or proof>now_seconds+10 then return false; end if;\n  end if;\n  return exists(select 1 from auth.sessions s join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id\n    join auth.users u on u.id=s.user_id join public.arnite_profiles p on p.id=u.id and p.email=u.email\n    where s.id=sid::uuid and s.user_id=actor and s.aal::text='aal2'\n    and s.oauth_client_id is null and (s.not_after is null or s.not_after>statement_timestamp()) and f.status::text='verified' and f.factor_type::text='totp'\n    and u.deleted_at is null and u.is_anonymous is false\n    and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until<=statement_timestamp()));\nend $function$;\nCREATE OR REPLACE FUNCTION arnite_private.coowner_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n select exists(select 1 from arnite_private.coowner_config c,public.arnite_profiles p\n   where c.singleton and c.enabled and p.id=auth.uid() and p.role='co_owner')\n   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)\n$function$;\nCREATE OR REPLACE FUNCTION arnite_private.managing_director_access()\n RETURNS boolean\n LANGUAGE sql\n STABLE SECURITY DEFINER\n SET search_path TO ''\nAS $function$\n select exists(select 1 from arnite_private.managing_director_config c,public.arnite_profiles p\n   where c.singleton and c.enabled and p.id=auth.uid() and p.role='managing_director')\n   and arnite_private.account_policy_allows_access() and arnite_private.coowner_live_proof(auth.uid(),false)\n$function$;")
 for(const [i,r] of roles.entries()){
   await db.query('insert into public.arnite_profiles values($1,$2,$3,now(),$4)',[id(i),'fake'+i+'@invalid.test',r,r])
   await db.query('insert into auth.users values($1,$2,null,now(),false,null,$3)',[id(i),'fake'+i+'@invalid.test',i===6?null:new Date(2026,0,i+1).toISOString()])
   await db.query('insert into auth.mfa_factors values($1,$2,\'verified\',\'totp\')',[factor(i),id(i)])
   await db.query('insert into auth.sessions values($1,$2,$3,\'aal2\',null,null)',[sid(i),id(i),factor(i)])
   await db.query('insert into public.arnite_account_acknowledgments values($1,\'fixture-version\')',[id(i)])
 }
 await db.exec(`alter table public.arnite_profiles enable row level security; grant select on public.arnite_profiles to authenticated;
 create policy own on public.arnite_profiles for select to authenticated using(id=auth.uid());
 create policy coowner on public.arnite_profiles for select to authenticated using(arnite_private.coowner_access());
 create policy terms on public.arnite_profiles as restrictive for select to authenticated using(id=auth.uid() or arnite_private.account_policy_allows_access());
 create policy restrictions on public.arnite_profiles as restrictive for all to authenticated using(arnite_private.canary_phase2_access());`)
 const phase1=await readFile(new URL('../../supabase/proposals/arnite_staff_directory_phase1_readiness.sql',import.meta.url),'utf8')
 const phase2=await readFile(new URL('../../supabase/proposals/arnite_staff_directory_phase2_page.sql',import.meta.url),'utf8')
 const revokePage=await readFile(new URL('../../supabase/proposals/arnite_staff_directory_page_revoke.sql',import.meta.url),'utf8')
 const policySnapshot=async()=> (await db.query("select polname,polroles::text,polcmd,polpermissive,pg_get_expr(polqual,polrelid) as qual from pg_policy where polrelid='public.arnite_profiles'::regclass order by polname")).rows
 const originalPolicies=await policySnapshot()
 await assert.rejects(db.exec(phase2));await db.exec('ROLLBACK')
 await db.exec(phase1)
 const noPage=(await db.query("select to_regprocedure('public.arnite_staff_directory_page(text,text,text,text,integer,integer)') is null as page_absent,to_regprocedure('arnite_private.staff_directory_page(text,text,text,text,integer,integer)') is null as private_absent")).rows[0]
 assert.deepEqual(noPage,{page_absent:true,private_absent:true})
 for(const name of ['public.arnite_staff_directory_ready()','arnite_private.staff_directory_ready()']){
  const grants=(await db.query("select has_function_privilege('authenticated',$1,'EXECUTE') as member,has_function_privilege('anon',$1,'EXECUTE') as anon,has_function_privilege('service_role',$1,'EXECUTE') as svc",[name])).rows[0]
  assert.deepEqual(grants,{member:true,anon:false,svc:false})
 }
 const actor=(i,aal='aal2',s=sid(i))=>db.query("select set_config('test.uid',$1,false),set_config('test.aal',$2,false),set_config('test.sid',$3,false)",[id(i),aal,s])
 const read=()=>db.query("select * from public.arnite_staff_directory_page('all','newest','','auto',0,26)")
 const mutate=async(sql,params)=>{await db.exec('reset role');await db.query(sql,params);await db.exec('set role authenticated')}
 await db.exec('set role authenticated');await actor(0)
 const ready=()=>db.query('select public.arnite_staff_directory_ready() as ok')
 assert.equal((await ready()).rows[0].ok,true)
 await assert.rejects(read)
 await actor(2,'aal1');await assert.rejects(ready,e=>e.code==='PT428')
 await actor(4);await assert.rejects(ready)
 await db.exec('reset role')
 await db.exec(phase2)
 assert.deepEqual(await policySnapshot(),originalPolicies)
 await db.exec('set role authenticated')
 for(const i of [0,1,2,3]){await actor(i);let result=await read();assert.equal(result.rows.length,roles.length);assert.deepEqual(Object.keys(result.rows[0]).sort(),['display_name','email','id','last_sign_in_at','role']);assert.equal(result.rows.at(-1).last_sign_in_at,null)}
 for(const i of [4,5,6]){await actor(i);await assert.rejects(read)}
 for(const i of [0,2,3]){await actor(i,'aal1');await assert.rejects(read,e=>e.code==='PT428');await actor(i,'aal2',sid(1));await assert.rejects(read)}
 await actor(2);await mutate("update auth.mfa_factors set status='unverified' where id=$1",[factor(2)]);await assert.rejects(read,e=>e.code==='PT428')
 await mutate("update auth.mfa_factors set status='verified' where id=$1",[factor(2)]);assert.equal((await read()).rows.length,roles.length)
 await mutate("update auth.sessions set not_after=now()-interval '1 minute' where id=$1",[sid(2)]);await assert.rejects(read)
 await actor(3);await mutate("delete from public.arnite_account_acknowledgments where user_id=$1",[id(3)]);await assert.rejects(read)
 await mutate("insert into public.arnite_account_acknowledgments values($1,'fixture-version')",[id(3)]);assert.equal((await read()).rows.length,roles.length)
 await mutate("insert into arnite_private.canary_phase1_targets values($1)",[id(3)]);await mutate("insert into arnite_private.canary_phase2_state values($1,'banned',null)",[id(3)]);await assert.rejects(read)
 await assert.rejects(db.query("select * from auth.users"));await assert.rejects(db.query("update public.arnite_profiles set role='owner'"))
 await db.exec('reset role');await db.exec(revokePage)
 assert.deepEqual(await policySnapshot(),originalPolicies)
 await db.exec('set role authenticated');await actor(0);assert.equal((await ready()).rows[0].ok,true);await assert.rejects(read)
 }finally{await db.close()}
})
