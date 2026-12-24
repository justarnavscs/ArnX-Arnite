import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const id = i => '10000000-0000-4000-8000-' + String(i).padStart(12,'0')
const [OWNER, ADMIN, OTHER, TARGET, POST, CHANGED, NEWPOST] = [1,2,3,4,5,6,7].map(id)
test('actor-specific audit and compensation preserve later work, deny unverified owner and replay', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  // Deliberately isolated schema and synthetic provider/helper; this is not a
  // hosted MFA proof. The proposal must be rehearsed against actual #80 later.
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema arnite_private;
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    create table public.arnite_profiles(id uuid primary key, role text not null);
    create table public.arnite_posts(id uuid primary key,title text not null,summary text not null,body_html text not null,
      cover_url text, cover_alt text not null default '', published boolean not null default false,
      draft_writer_id uuid,like_count integer not null default 0);
    create function arnite_private.account_policy_allows_access() returns boolean language sql as 'select true';
    create function arnite_private.require_recent_account_control_totp(caller uuid) returns void language plpgsql as $$
    begin
      if caller is distinct from auth.uid() or current_setting('fixture.totp',true) is distinct from 'verified' then
        raise sqlstate 'PT428'; end if;
    end $$;
    create function arnite_private.set_role(target uuid,new_role text) returns void language plpgsql as $$
    begin
      if not exists(select 1 from public.arnite_profiles where id=auth.uid() and role='owner') then raise insufficient_privilege; end if;
      update public.arnite_profiles set role=new_role where id=target and role<>'owner' and target<>auth.uid();
      if not found then raise insufficient_privilege; end if;
    end $$;
  `)
  const q = async (s,p) => (await db.query(s,p)).rows
  for (const [who,role] of [[OWNER,'owner'],[ADMIN,'admin'],[OTHER,'admin'],[TARGET,'commenter']])
    await q('insert into public.arnite_profiles values($1,$2)',[who,role])
  for(const post of [POST,CHANGED]) await q("insert into public.arnite_posts(id,title,summary,body_html,published) values($1,'Original','Summary','<p>Original</p>',true)",[post])
  await db.exec(await readFile('supabase/proposals/arnite_actor_undo.sql','utf8'))
  const actor = async (who, proof='none') => { await q("select set_config('request.jwt.claim.sub',$1,false),set_config('fixture.totp',$2,false)",[who,proof]) }
  await actor(ADMIN)
  await q("update public.arnite_profiles set role='moderator' where id=$1",[TARGET])
  await q("update public.arnite_posts set title='Rogue edit' where id=$1 or id=$2",[POST,CHANGED])
  await q("insert into public.arnite_posts(id,title,summary,body_html,published) values($1,'New rogue post','Summary','<p>Text</p>',true)",[NEWPOST])
  await actor(OTHER)
  await q("update public.arnite_posts set title='Newer legitimate edit' where id=$1",[CHANGED])
  // Likes aren't edited by compensation nor treated as editorial changes.
  await q('update public.arnite_posts set like_count=7 where id=$1',[POST])
  const preview=()=>q('select * from arnite_private.preview_actor_undo($1)',[ADMIN])
  await assert.rejects(preview(),e=>e.code==='42501')
  await actor(OWNER)
  await assert.rejects(preview(),e=>e.code==='PT428')
  await actor(OWNER,'verified')
  const rows=await preview()
  assert.equal(rows.length,4)
  const events=Object.fromEntries(rows.map(r=>[r.target,r.event_id]))
  assert.equal(rows.find(r=>r.target===CHANGED).status,'newer_change_conflict')
  const apply=(ids,who=ADMIN)=>q('select * from arnite_private.apply_actor_undo($1,$2)',[who,ids])
  await assert.rejects(apply([events[POST]],OTHER), e=>e.code==='PT422')
  await assert.rejects(apply([events[POST],events[CHANGED]]),e=>e.code==='PT409')
  assert.equal((await q('select title from public.arnite_posts where id=$1',[POST]))[0].title,'Rogue edit')
  const result=await apply([events[POST],events[TARGET],events[NEWPOST]])
  assert.equal(result.length,3); assert.ok(result.every(r=>r.outcome==='compensated'))
  const original=(await q('select title,like_count from public.arnite_posts where id=$1',[POST]))[0]
  assert.deepEqual(original,{title:'Original',like_count:7})
  assert.equal((await q('select published from public.arnite_posts where id=$1',[NEWPOST]))[0].published,false)
  assert.equal((await q('select title from public.arnite_posts where id=$1',[CHANGED]))[0].title,'Newer legitimate edit')
  assert.equal((await q('select role from public.arnite_profiles where id=$1',[TARGET]))[0].role,'commenter')
  const replay=await apply([events[POST],events[TARGET],events[NEWPOST]])
  assert.ok(replay.every(r=>r.outcome==='already_compensated'))
  await assert.rejects(q('delete from arnite_private.actor_edit_audit'),e=>e.code==='42501')
  await assert.rejects(q('truncate arnite_private.actor_edit_compensations'),e=>e.code==='42501')
  await db.exec('set role authenticated')
  await assert.rejects(preview(),e=>e.code==='42501')
})
