import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const id=n=>'20000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [OWNER,ADMIN,TARGET,SESSION,FACTOR]=[1,2,3,4,5].map(id)
test('independent role step-up proposal is fail-closed when enabled and leaves disabled policy intact',async t=>{
 const db=new PGlite();t.after(()=>db.close())
 await db.exec(`
  create role anon;create role authenticated;create role service_role;
  create schema auth;create schema arnite_private;
  create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''fixture.actor'',true),'''')::uuid';
  create function auth.jwt() returns jsonb language sql stable as 'select coalesce(nullif(current_setting(''fixture.claims'',true),''''),''{}'')::jsonb';
  create function arnite_private.account_policy_allows_access() returns boolean language sql stable as 'select true';
  create table public.arnite_profiles(id uuid primary key,role text not null);
  create table auth.sessions(id uuid primary key,user_id uuid,aal text,not_after timestamptz,factor_id uuid);
  create table auth.mfa_factors(id uuid primary key,user_id uuid,status text,factor_type text);
 `)
 const q=async(s,p)=>(await db.query(s,p)).rows
 for(const [u,r] of [[OWNER,'owner'],[ADMIN,'admin'],[TARGET,'commenter']])await q('insert into public.arnite_profiles values($1,$2)',[u,r])
 await q("insert into auth.mfa_factors values($1,$2,'verified','totp')",[FACTOR,OWNER])
 await q("insert into auth.sessions values($1,$2,'aal2',now()+interval '1 hour',$3)",[SESSION,OWNER,FACTOR])
 await db.exec(await readFile('supabase/proposals/arnite_role_change_step_up.sql','utf8'))
 const set=async(actor=OWNER,extra={})=>q("select set_config('fixture.actor',$1,false),set_config('fixture.claims',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated',aal:'aal2',session_id:SESSION,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}],...extra})])
 const change=(role,target=TARGET)=>q('update public.arnite_profiles set role=$1 where id=$2 returning role',[role,target])
 await set(ADMIN,{aal:'aal1'})
 assert.deepEqual(await change('moderator'),[{role:'moderator'}],'disabled proposal preserves existing underlying policy')
 await db.exec('update arnite_private.role_step_up_config set enabled=true')
 await assert.rejects(change('viewer'),e=>e.code==='42501')
 await set(OWNER,{aal:'aal1'})
 await assert.rejects(change('viewer'),e=>e.code==='PT428')
 await set(OWNER,{amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)-301}]})
 await assert.rejects(change('viewer'),e=>e.code==='PT428')
 await set(OWNER,{session_id:id(99)})
 await assert.rejects(change('viewer'),e=>e.code==='PT428')
 await set()
 await q("update auth.mfa_factors set status='unverified' where id=$1",[FACTOR])
 await assert.rejects(change('viewer'),e=>e.code==='PT428')
 await q("update auth.mfa_factors set status='verified' where id=$1",[FACTOR])
 await assert.rejects(change('owner'),e=>e.code==='42501')
 await assert.rejects(change('admin',OWNER),e=>e.code==='42501')
 assert.deepEqual(await change('viewer'),[{role:'viewer'}])
 await q('delete from auth.sessions where id=$1',[SESSION])
 await assert.rejects(change('commenter'),e=>e.code==='PT428')
 await db.exec('set role authenticated')
 await assert.rejects(q('update arnite_private.role_step_up_config set enabled=false'),e=>e.code==='42501')
})
