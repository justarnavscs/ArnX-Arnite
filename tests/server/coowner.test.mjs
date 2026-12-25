import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,OTHER,TARGET,OS,OF,CS,CF]=[1,2,3,4,5,6,7,8].map(id)
test('Co-owner proposal protects pinned owner, fresh assignment, restricted delegation and rollback',async t=>{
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
 await db.exec(await readFile('supabase/proposals/arnite_managing_director.sql','utf8'))
 await db.exec(await readFile('supabase/proposals/arnite_staff_promotion_status.sql','utf8'))
 const subject=async(actor=OWNER,sid=OS,extra={})=>{await db.exec('reset role');await q("select set_config('fixture.actor',$1,false),set_config('fixture.claims',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated',is_anonymous:false,aal:'aal2',session_id:sid,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}],...extra})]);await db.exec('set role authenticated')}
 const status=async(target=ADMIN,kind='co_owner')=>(await q('select public.arnite_staff_promotion_status($1,$2) status',[target,kind]))[0].status
 const grant=(target=ADMIN,promote=true)=>q('select public.arnite_set_coowner($1,$2,$3)',[target,promote?'admin':'co_owner',promote])
 const role=(target,next)=>q('select public.arnite_set_role($1,$2)',[target,next])
 await subject();assert.equal(await status(),'unavailable');await assert.rejects(grant(),e=>e.code==='42501')
 await db.exec('reset role');await db.exec('update arnite_private.coowner_config set enabled=true')
 await subject(OWNER,OS,{aal:'aal1'});assert.equal(await status(),'needs_authenticators');assert.equal(await status(OTHER),'needs_authenticators');assert.equal(await status(TARGET),'not_eligible');assert.equal(await status(ADMIN,'managing_director'),'unavailable')
 await assert.rejects(status(OWNER),e=>e.code==='42501')
 await subject(ADMIN,CS);await assert.rejects(status(OTHER),e=>e.code==='42501')
 await subject(OWNER,OS,{client_id:id(20)});await assert.rejects(status(),e=>e.code==='42501')
 await subject(OWNER,CS);await assert.rejects(status(),e=>e.code==='42501')
 await subject(OWNER,OS,{aal:'aal1'});await assert.rejects(grant(),e=>e.code==='PT428')
 await subject(ADMIN,CS);await assert.rejects(grant(OTHER),e=>e.code==='42501')
 await subject();await assert.rejects(grant(OTHER),e=>e.code==='42501')
 for (const extra of [{is_anonymous:true},{is_anonymous:null},{client_id:id(20)},{role:'service_role'},{sub:ADMIN},{session_id:CS}]) {
   await subject(OWNER,OS,extra);await assert.rejects(grant(),e=>e.code==='PT428')
 }
 for (const [column,bad,restore] of [
   ['oauth_client_id',id(20),null],
 ]) {
   await db.exec('reset role');await q('update auth.sessions set '+column+'=$1 where id=$2',[bad,OS]);
   await subject();await assert.rejects(grant(),e=>e.code==='PT428')
   await db.exec('reset role');await q('update auth.sessions set '+column+'=$1 where id=$2',[restore,OS])
 }
 for (const [column,bad,restore] of [
   ['is_anonymous',true,false],['deleted_at',new Date().toISOString(),null],['email','different@test.invalid',ADMIN+'@test.invalid']
 ]) {
   await db.exec('reset role');await q('update auth.users set '+column+'=$1 where id=$2',[bad,ADMIN]);
   // Some schema versions sync Auth email to profile; explicitly mismatch the two.
   if(column==='email') await q('update public.arnite_profiles set email=$1 where id=$2',[ADMIN+'@test.invalid',ADMIN])
   await subject();await assert.rejects(grant(),e=>e.code==='42501')
   await db.exec('reset role');await q('update auth.users set '+column+'=$1 where id=$2',[restore,ADMIN])
 }
 await db.exec('reset role');await q('update auth.users set deleted_at=now() where id=$1',[OWNER])
 await subject();await assert.rejects(grant(),e=>e.code==='PT428')
 await db.exec('reset role');await q('update auth.users set deleted_at=null where id=$1',[OWNER])
 await subject();await assert.rejects(grant(),e=>e.code==='42501') // one factor cannot protect recovery.
 await db.exec('reset role');await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[id(21),ADMIN]);await subject();
 assert.equal(await status(),'eligible');await grant();assert.equal(await status(),'not_eligible');await assert.rejects(role(ADMIN,'viewer'),e=>e.code==='42501')
 await assert.rejects(q('select public.arnite_set_admin($1,false)',[ADMIN]),e=>e.code==='42501')
 // Even privileged account deletion or cascading auth.users deletion must
 // not silently remove a Co-owner; original Owner must revoke first.
 await db.exec('reset role')
 await assert.rejects(q('delete from public.arnite_profiles where id=$1',[ADMIN]),e=>e.code==='42501')
 await assert.rejects(q('delete from auth.users where id=$1',[ADMIN]),e=>e.code==='42501')
 assert.equal((await q('select count(*)::int as n from auth.users where id=$1',[ADMIN]))[0].n,1)
 await subject(ADMIN,CS);await role(TARGET,'writer')
 assert.ok((await q('select id from public.arnite_profiles')).length===4)
 await assert.rejects(role(OWNER,'viewer'),e=>e.code==='42501')
 await assert.rejects(q('select public.arnite_set_admin($1,false)',[OWNER]),e=>e.code==='42501')
 await assert.rejects(q("update public.arnite_profiles set role='owner' where id=$1",[ADMIN]),e=>e.code==='42501')
 await assert.rejects(role(ADMIN,'admin'),e=>e.code==='42501')
 await assert.rejects(role(OTHER,'co_owner'),e=>e.code==='22023')
 await assert.rejects(grant(OTHER),e=>e.code==='42501')
 await q("insert into public.arnite_posts(title,summary,body_html,published) values('Coowner post','text','<p>text</p>',true)")
 await q("update public.arnite_site_versions set content='{\"title\":\"Draft\"}' where stage='draft'")
 assert.deepEqual(await q("update public.arnite_site_versions set content='{\"title\":\"Unauthorized\"}' where stage='published' returning stage"),[])
 await assert.rejects(q('select public.arnite_publish_site_draft(1,0)'),e=>e.code==='42501')
 await assert.rejects(q('select public.arnite_owner_notification_activity()'),e=>e.code==='42501')
 await assert.rejects(q('select * from arnite_private.coowner_role_audit'),e=>e.code==='42501')
 await db.exec('reset role');await assert.rejects(q('delete from arnite_private.coowner_role_audit'),e=>e.code==='42501')
 // Ordinary Admin and Owner behavior still matches the existing setter.
 await subject(OTHER,CS);await assert.rejects(role(TARGET,'viewer'),e=>e.code==='42501') // Admin cannot change Writer.
 await subject();await role(TARGET,'viewer');await role(TARGET,'writer')
 await db.exec('reset role');await db.exec('update arnite_private.coowner_config set enabled=false')
 await subject(ADMIN,CS);await assert.rejects(role(TARGET,'viewer'),e=>e.code==='42501')
 await subject();await grant(ADMIN,false)
 await db.exec('reset role')
 assert.deepEqual(await q('select role from public.arnite_profiles where id=$1',[OWNER]),[{role:'owner'}])
 assert.equal((await q('select count(*)::int as n from arnite_private.coowner_role_audit'))[0].n,3)
})
