import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const id = (i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`
const [OWNER, ADMIN, WRITER, OTHER_WRITER, MOD, COMMENTER, VIEWER, STALE] = Array.from({ length: 8 }, (_, i) => id(i + 1))
const [PUBLIC, STAFF_DRAFT, OLD_POST, PUBLIC_COMMENT, ARCHIVED_COMMENT] = Array.from({ length: 5 }, (_, i) => id(i + 21))
const currentPolicy = '2026-12-14'
const baseline = '20261216163634_arnite_owner_notification_activity.sql'
const denied = (err) => err.code === '42501'

test('least-privilege role rollout preserves staff editorial access and enforces private Writer drafts', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    grant usage on schema auth to anon, authenticated;
  `)
  const folder = 'supabase/migrations/'
  const migrations = (await readdir(folder)).filter(f => f.endsWith('.sql')).sort()
  for (const filename of migrations.filter(f => f <= baseline)) await db.exec(await readFile(folder + filename, 'utf8'))
  const query = async (sql, vars) => (await db.query(sql, vars)).rows
  const change = (target, role) => query('select public.arnite_set_role($1,$2)', [target, role])
  const legacy = (target, admin) => query('select public.arnite_set_admin($1,$2)', [target, admin])
  const subject = async (who, as = 'authenticated') => {
    await db.exec('reset role')
    if (as === 'anon') await db.exec('set role anon')
    if (as === 'authenticated') await db.exec('set role authenticated')
    await query("select set_config('request.jwt.claim.sub',$1,false)", [who || ''])
  }
  const visible = async () => (await query('select id from public.arnite_posts order by title')).map(row => row.id)
  const drafts = async () => (await query('select id from public.arnite_posts where not published order by title')).map(row => row.id)
  const addDraft = async (name) => (await query(
    "insert into public.arnite_posts(title,summary,body_html) values($1,'Summary','<p>Story</p>') returning id, published", [name],
  ))[0]

  for (const user of [OWNER, ADMIN, WRITER, OTHER_WRITER, MOD, COMMENTER, VIEWER, STALE]) {
    await query('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values ($1,$2,now(),$3)', [
      user, `${user}@test.invalid`, { role: 'owner', display_name: 'Test account' },
    ])
    if (user !== STALE) await query('insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,$2)', [user,currentPolicy])
  }
  for (const [user, role] of [[OWNER,'owner'],[ADMIN,'admin'],[MOD,'moderator'],[VIEWER,'viewer']]) {
    await query('update public.arnite_profiles set role=$2 where id=$1', [user, role])
  }
  for (const [post, title, published] of [[PUBLIC,'Public article',true],[STAFF_DRAFT,'Staff draft',false],[OLD_POST,'Archived article',false]]) {
    await query("insert into public.arnite_posts(id,title,summary,body_html,published) values($1,$2,'Summary','<p>Story</p>',$3)", [post,title,published])
  }
  await query("insert into public.arnite_comments(id,post_id,user_id,body) values($1,$2,$3,'fixture'),($4,$5,$3,'archived fixture')",
    [PUBLIC_COMMENT,PUBLIC,COMMENTER,ARCHIVED_COMMENT,OLD_POST])
  await db.exec('update arnite_private.account_policy_config set enforce_account_access=true')

  const roleMigration = migrations.find(f => f.endsWith('_arnite_least_privilege_roles.sql'))
  assert.ok(roleMigration)
  await db.exec(await readFile(folder + roleMigration, 'utf8'))
  await db.exec(await readFile('docs/rollouts/arnite-writer-own-publication-candidate.sql','utf8'))
  assert.deepEqual((await query('select role from public.arnite_profiles order by id')).map(row => row.role),
    ['owner','admin','commenter','commenter','moderator','commenter','viewer','commenter'], 'no assigned roles changed during migration')
  assert.equal((await query("select count(*)::int as total from public.arnite_posts where draft_writer_id is not null"))[0].total, 0, 'no existing draft assigned')

  await subject(null,'anon')
  assert.deepEqual(await visible(), [PUBLIC])
  await assert.rejects(query('select draft_writer_id from public.arnite_posts'), denied)
  await assert.rejects(change(COMMENTER,'writer'), denied)
  await subject(ADMIN)
  assert.deepEqual((await drafts()).sort(), [OLD_POST, STAFF_DRAFT].sort())
  await change(COMMENTER,'viewer')
  await change(COMMENTER,'commenter')
  await assert.rejects(change(COMMENTER,'writer'), denied)
  await assert.rejects(query("select arnite_private.set_role($1,'writer')",[COMMENTER]), denied)
  await assert.rejects(query('select public.arnite_owner_notification_activity()'), denied)
  await subject(OWNER)
  await assert.rejects(change(OWNER,'viewer'), denied)
  await assert.rejects(legacy(OWNER,false), denied)
  await assert.rejects(change(COMMENTER,'owner'), e => e.code === '22023')
  assert.equal((await query('select public.arnite_owner_notification_activity()')).length,1)
  for (const user of [WRITER, OTHER_WRITER, STALE]) await change(user,'writer')
  await subject(ADMIN)
  await assert.rejects(change(WRITER,'viewer'), denied)
  await assert.rejects(legacy(WRITER,true), denied)

  await subject(STALE)
  await assert.rejects(addDraft('No policy acceptance'), denied)
  await subject(OTHER_WRITER)
  const foreign = await addDraft('Another writer draft')
  await subject(WRITER)
  assert.deepEqual(await drafts(), [])
  const mine = await addDraft('Writer draft')
  assert.equal(mine.published,false)
  assert.deepEqual(await drafts(), [mine.id])
  assert.deepEqual(await visible(), [PUBLIC,mine.id])
  await assert.rejects(query('select draft_writer_id from public.arnite_posts where id=$1',[mine.id]), denied)
  await assert.rejects(query("update public.arnite_posts set draft_writer_id=$1 where id=$2",[OTHER_WRITER,mine.id]),denied)
  await assert.rejects(query("insert into public.arnite_posts(title,summary,body_html,published) values('Forced','Summary','<p>Story</p>',true)"),denied)
  await assert.rejects(query("insert into public.arnite_posts(title,summary,body_html,cover_url) values('Forced','Summary','<p>Story</p>','https://fixture.test/cover')"),denied)
  await assert.rejects(query("update public.arnite_posts set cover_url='https://fixture.test/cover' where id=$1",[mine.id]),denied)
  assert.deepEqual(await query('update public.arnite_posts set published=true where id=$1 returning id',[foreign.id]), [])
  for (const post of [PUBLIC, STAFF_DRAFT, OLD_POST, foreign.id]) {
    assert.deepEqual(await query("update public.arnite_posts set title='Forbidden' where id=$1 returning id",[post]), [])
  }
  await assert.rejects(query('delete from public.arnite_posts where id=$1',[mine.id]),denied)
  await assert.rejects(change(WRITER,'admin'),denied)
  await assert.rejects(query("update public.arnite_profiles set role='admin' where id=$1",[WRITER]),denied)
  await assert.rejects(query('select public.arnite_owner_notification_activity()'),denied)
  await assert.rejects(query("insert into public.arnite_comments(post_id,body) values($1,'writer comment')",[PUBLIC]),denied)
  await assert.rejects(query("insert into public.arnite_likes(post_id) values($1)",[PUBLIC]),denied)
  assert.deepEqual(await query("update public.arnite_posts set title='Writer revised' where id=$1 returning id",[mine.id]),[{id:mine.id}])

  await subject(ADMIN)
  assert.ok((await drafts()).includes(mine.id), 'admin can review draft')
  await query("update public.arnite_posts set cover_url='https://fixture.test/approved-cover' where id=$1",[mine.id])
  await subject(WRITER)
  assert.equal((await query("update public.arnite_posts set summary='Writer changed copy' where id=$1 returning id",[mine.id])).length,1)
  await assert.rejects(query('update public.arnite_posts set cover_url=null where id=$1',[mine.id]),denied)
  await subject(WRITER)
  assert.deepEqual(await query('update public.arnite_posts set published=true where id=$1 returning published',[mine.id]),[{published:true}])
  assert.deepEqual(await query('update public.arnite_posts set published=false where id=$1 returning id',[mine.id]),[])
  await subject(null,'anon')
  assert.ok((await visible()).includes(mine.id))
  await subject(OWNER)
  await query('update public.arnite_posts set published=false where id=$1',[mine.id])
  await subject(WRITER)
  assert.ok(!(await drafts()).includes(mine.id), 'archiving never reopens previous author access')
  assert.deepEqual(await query("update public.arnite_posts set title='After publication' where id=$1 returning id",[mine.id]), [])

  await subject(MOD)
  assert.deepEqual(await drafts(), [])
  await assert.rejects(addDraft('Moderator cannot write'),denied)
  await assert.rejects(query('select public.arnite_owner_notification_activity()'),denied)
  assert.deepEqual(await query('select id from public.arnite_profiles'),[{id:MOD}])
  assert.deepEqual(await query('delete from public.arnite_comments where id=$1 returning id',[ARCHIVED_COMMENT]),[])
  assert.deepEqual(await query('delete from public.arnite_comments where id=$1 returning id',[PUBLIC_COMMENT]),[{id:PUBLIC_COMMENT}])
  await subject(COMMENTER)
  await query("insert into public.arnite_comments(post_id,body) values($1,'ordinary comment')",[PUBLIC])
  await query('insert into public.arnite_likes(post_id) values($1)',[PUBLIC])
  assert.deepEqual(await query('delete from public.arnite_comments where post_id=$1 returning id',[PUBLIC]),[])
  await subject(VIEWER)
  await assert.rejects(query("insert into public.arnite_comments(post_id,body) values($1,'denied')",[PUBLIC]),denied)
  assert.deepEqual(await visible(), [PUBLIC])

  await subject(OWNER)
  await change(OTHER_WRITER,'viewer')
  await subject(OTHER_WRITER)
  assert.deepEqual(await drafts(), [])
  assert.deepEqual(await query("update public.arnite_posts set title='Revoked' where id=$1 returning id",[foreign.id]),[])
  await subject(null,'postgres')
  assert.deepEqual(await query('select draft_writer_id from public.arnite_posts where id=$1',[mine.id]),[{draft_writer_id:null}])
  assert.deepEqual(await query('select id from public.arnite_comments where id=$1',[ARCHIVED_COMMENT]),[{id:ARCHIVED_COMMENT}])
  await assert.rejects(query("update public.arnite_profiles set role='admin' where id=$1",[OWNER]),denied)
  await db.exec("update arnite_private.account_policy_config set current_version='2099-01-01'")
  await subject(OWNER)
  await assert.rejects(change(STALE,'viewer'),denied)
})
