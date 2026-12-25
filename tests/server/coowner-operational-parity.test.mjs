import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
const id=n=>'30000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,OTHER,TARGET,OS,OF,CS,CF]=[1,2,3,4,5,6,7,8].map(id)
test('Co-owner operational parity is independent, revision-bound, MFA-gated and revocable',async t=>{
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

 await db.exec(await readFile('supabase/proposals/arnite_owner_traffic_snapshot.sql','utf8'))
 await db.exec(await readFile('supabase/proposals/arnite_coowner_operational_parity.sql','utf8'))
 await db.exec('update arnite_private.coowner_config set enabled=true')
 await db.exec('update arnite_private.traffic_analytics_snapshot set enabled=true')
 await q('select arnite_private.record_traffic_analytics_snapshot(now(),$1,$2)',[12,4])
 await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[id(21),ADMIN])
 await subject();await grant()
 const denied=fn=>assert.rejects(fn(),e=>e.code==='42501')
 const publish=(draft=1,live=0)=>q('select * from public.arnite_coowner_publish_site_draft($1,$2)',[draft,live])
 const traffic=()=>q('select public.arnite_coowner_traffic_snapshot() as snapshot')
 await subject(ADMIN,CS)
 await q("update public.arnite_site_versions set content=$1 where stage='draft'",[{headline:'Reviewed draft'}])
 await denied(publish);await denied(traffic)
 await db.exec('reset role')
 await db.exec('update arnite_private.coowner_operations_config set publish_homepage=true,traffic_analytics=true')
 await subject(ADMIN,CS,{amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)-301}]})
 await assert.rejects(publish(),e=>e.code==='PT428')
 await assert.rejects(traffic(),e=>e.code==='PT428')
 await subject(OTHER,CS);await denied(publish);await denied(traffic)
 await subject(ADMIN,CS)
 assert.equal((await traffic())[0].snapshot.visitors,4)
 await denied(()=>q('select * from arnite_private.traffic_analytics_snapshot'))
 await denied(()=>q('select arnite_private.record_traffic_analytics_snapshot(now(),2,1)'))
 await denied(()=>q('select arnite_private.require_coowner_operation($1)',['arbitrary']))
 // Direct published-row updates do not become authorized.
 assert.equal((await q("update public.arnite_site_versions set content=$1 where stage='published' returning stage",[{headline:'Not reviewed'}])).length,0)
 await assert.rejects(publish(0),e=>e.code==='PT409')
 await assert.rejects(publish(1,1),e=>e.code==='PT409')
 const p=await publish();assert.equal(p[0].stage,'published');assert.equal(p[0].revision,1)
 assert.equal(p[0].content.headline,'Reviewed draft')
 await assert.rejects(publish(),e=>e.code==='PT409')
 await denied(()=>q('select public.arnite_set_coowner($1,$2,$3)',[OTHER,'admin',true]))
 await denied(()=>q('select public.arnite_owner_traffic_snapshot()'))
 await db.exec('reset role')
 assert.equal((await q('select count(*)::int as n from arnite_private.coowner_homepage_publication_audit'))[0].n,1)
 await denied(()=>q('delete from arnite_private.coowner_homepage_publication_audit'))
 await subject();assert.equal((await q('select public.arnite_owner_traffic_snapshot() as snapshot'))[0].snapshot.pageviews,12)
 await grant(ADMIN,false)
 await subject(ADMIN,CS);await denied(traffic);await denied(publish)
})
