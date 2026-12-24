import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,OTHER,TARGET,OS,OF,CS,CF]=[1,2,3,4,5,6,7,8].map(id)
test('Managing Director: pinned owner, isolated operational rights and fail-closed delegation',async t=>{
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
 await q("update public.arnite_profiles set role='owner' where id=$1",[OWNER]);await q("update public.arnite_profiles set role='admin' where id in ($1,$2)",[ADMIN,OTHER]);await q("update public.arnite_profiles set role='commenter' where id=$1",[TARGET])
 for(const [u,s,f] of [[OWNER,OS,OF],[ADMIN,CS,CF]]){await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[f,u]);await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[s,u,f])}
 await db.exec('update arnite_private.account_policy_config set enforce_account_access=true')
 await db.exec(await readFile('supabase/proposals/arnite_coowner.sql','utf8'))
 await db.exec(await readFile('supabase/proposals/arnite_managing_director.sql','utf8'))
 const subject=async(actor=OWNER,sid=OS,extra={})=>{await db.exec('reset role');await q("select set_config('fixture.actor',$1,false),set_config('fixture.claims',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated',is_anonymous:false,aal:'aal2',session_id:sid,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}],...extra})]);await db.exec('set role authenticated')}
 const grant=(target=ADMIN,promote=true)=>q('select public.arnite_set_managing_director($1,$2,$3)',[target,promote?'admin':'managing_director',promote])
 const change=(target,next)=>q('select public.arnite_set_role($1,$2)',[target,next])
 const deny=e=>e.code==='42501'
 await subject(); await assert.rejects(grant(),deny) // disabled.
 await db.exec('reset role');await db.exec('update arnite_private.managing_director_config set enabled=true')
 await subject(OWNER,OS,{aal:'aal1'});await assert.rejects(grant(),e=>e.code==='PT428')
 await subject(OWNER,OS,{amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)-310}]});await assert.rejects(grant(),e=>e.code==='PT428')
 await subject(ADMIN,CS);await assert.rejects(grant(OTHER),deny)
 await subject();await assert.rejects(grant(ADMIN),deny) // one factor not enough
 await db.exec('reset role');await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[id(21),ADMIN])
 await subject();await grant()
 await db.exec('reset role')
 await q("update auth.users set raw_user_meta_data='{\"role\":\"managing_director\"}' where id=$1",[TARGET])
 await subject(TARGET,CS,{user_metadata:{role:'managing_director'}})
 await assert.rejects(q("insert into public.arnite_posts(title,summary,body_html,published) values('Name spoof','text','<p>text</p>',true)"),deny)
 await db.exec('reset role')
 await assert.rejects(q('delete from public.arnite_profiles where id=$1',[ADMIN]),deny)
 await assert.rejects(q('delete from auth.users where id=$1',[ADMIN]),deny)
 await assert.rejects(q("update public.arnite_profiles set role='viewer' where id=$1",[ADMIN]),deny)
 await subject(ADMIN,CS,{aal:'aal1'})
 await assert.rejects(q("insert into public.arnite_posts(title,summary,body_html,published) values('Blocked','text','<p>text</p>',true)"),deny)
 await subject(ADMIN,CS)
 assert.deepEqual((await q('select id from public.arnite_profiles')).map(r=>r.id),[ADMIN])
 const post=(await q("insert into public.arnite_posts(title,summary,body_html,published) values('MD post','text','<p>text</p>',true) returning id"))[0].id
 assert.equal((await q("update public.arnite_posts set title='Updated' where id=$1 returning id",[post])).length,1)
 await subject(TARGET,id(29),{aal:'aal1'})
 const comment=(await q("insert into public.arnite_comments(post_id,body) values($1,'Sample comment') returning id",[post]))[0].id
 await subject(ADMIN,CS);assert.equal((await q('delete from public.arnite_comments where id=$1 returning id',[comment])).length,1)
 await assert.rejects(q('delete from public.arnite_posts where id=$1',[post]),deny)
 assert.equal((await q("update public.arnite_site_versions set content='{\"title\":\"Draft\"}' where stage='draft' returning stage")).length,1)
 assert.deepEqual(await q("update public.arnite_site_versions set content='{\"title\":\"Forbidden\"}' where stage='published' returning stage"),[])
 await assert.rejects(q('select public.arnite_publish_site_draft(1,0)'),deny)
 await assert.rejects(q('select public.arnite_owner_notification_activity()'),deny)
 await assert.rejects(change(TARGET,'viewer'),deny)
 await assert.rejects(change(OWNER,'admin'),deny)
 await assert.rejects(q('select public.arnite_set_admin($1,false)',[OWNER]),deny)
 await assert.rejects(q('select public.arnite_set_coowner($1,$2,$3)',[OTHER,'admin',true]),deny)
 await assert.rejects(grant(OTHER),deny)
 await assert.rejects(q('select * from arnite_private.managing_director_role_audit'),deny)
 await db.exec('reset role');await assert.rejects(q('delete from arnite_private.managing_director_role_audit'),deny)
 // Another verified Co-owner cannot revoke or assign MD, even by the generic setter.
 await q("insert into auth.mfa_factors values($1,$2,'verified','totp'),($3,$2,'verified','totp')",[id(24),OTHER,id(25)])
 await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[id(26),OTHER,id(24)])
 await db.exec('update arnite_private.coowner_config set enabled=true')
 await subject();await q('select public.arnite_set_coowner($1,$2,$3)',[OTHER,'admin',true])
 await subject(OTHER,id(26));await assert.rejects(change(ADMIN,'admin'),deny);await assert.rejects(grant(ADMIN,false),deny)
 // Loss of active provider proof and independent MD switch fail closed.
 await db.exec('reset role');await q('delete from auth.sessions where id=$1',[CS])
 await subject(ADMIN,CS);await assert.rejects(q("insert into public.arnite_posts(title,summary,body_html,published) values('No session','text','<p>text</p>',true)"),deny)
 await db.exec('reset role');await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[CS,ADMIN,CF])
 await db.exec('update arnite_private.managing_director_config set enabled=false')
 await subject(ADMIN,CS);await assert.rejects(q("insert into public.arnite_posts(title,summary,body_html,published) values('Off','text','<p>text</p>',true)"),deny)
 await subject(OTHER,id(26));await change(TARGET,'writer') // Co-owner remains functional.
 await subject();await grant(ADMIN,false)
 await db.exec('reset role')
 assert.deepEqual(await q('select role from public.arnite_profiles where id=$1',[OWNER]),[{role:'owner'}])
 assert.deepEqual(await q('select role from public.arnite_profiles where id=$1',[ADMIN]),[{role:'admin'}])
 assert.equal((await q('select count(*)::int as n from arnite_private.managing_director_role_audit'))[0].n,2)
})
