import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
const [READER, VIEWER, POST] = [id(1), id(2), id(3)]

test('database language trigger protects direct authenticated writes without changing RLS or mutating existing comments', async t => {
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
  const dir = 'supabase/migrations/'
  const migrations = (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()
  for (const name of migrations.filter(f => f <= '20261216163634_arnite_owner_notification_activity.sql')) {
    await db.exec(await readFile(dir + name, 'utf8'))
  }
  for (const name of ['20261221100000_arnite_write_limit_coverage.sql', '20261222004000_arnite_least_privilege_roles.sql']) {
    await db.exec(await readFile(dir + name, 'utf8'))
  }
  const query = async (sql, params) => (await db.query(sql, params)).rows
  for (const user of [READER, VIEWER]) {
    await query('insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,now(),$3)', [user, user + '@test.invalid', { display_name: 'Test reader' }])
    await query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')", [user])
  }
  await query("update public.arnite_profiles set role='viewer' where id=$1", [VIEWER])
  await query("insert into public.arnite_posts(id,title,summary,body_html,published) values($1,'Article','Summary','<p>Test</p>',true)", [POST])
  await query("insert into public.arnite_comments(post_id,user_id,body) values($1,$2,'Legacy shit')", [POST, READER])
  await db.exec('update arnite_private.account_policy_config set enforce_account_access=true')
  await db.exec(await readFile('supabase/proposals/arnite_comment_moderation.sql', 'utf8'))

  const subject = async (who, role = 'authenticated') => {
    await db.exec('reset role')
    await query("select set_config('request.jwt.claim.sub',$1,false)", [who || ''])
    if (role !== 'postgres') await db.exec('set role ' + role)
  }
  const add = body => query('insert into public.arnite_comments(post_id,body) values($1,$2)', [POST, body])
  await subject(READER)
  for (const body of [
    'FUCK!', 'a fucking nuisance', 'ＦＵＣＫ', 'f\u200buck', 'f.u.c.k', 'sh1t', 'f*ck',
    'behenchod!', 'CHUTIYA', 'तुम चूतिया हो', 'मादरचोद', 'बहनचोद',
  ]) {
    await assert.rejects(add(body), err => err.code === 'PT422', body)
  }
  for (const body of ['Great article!', 'The assistant can assess the class assignment.', 'A shiitake mushroom recipe', 'Dickens wrote books.', 'बहुत अच्छा लेख।', 'Love the work.']) {
    await add(body)
  }
  await assert.rejects(add('Seventh clean comment'), err => err.code === 'PT429')
  await assert.rejects(query("select arnite_private.enforce_comment_language()"), err => err.code === '42501')
  await subject(VIEWER)
  await assert.rejects(add('A viewer cannot post'), err => err.code === '42501')
  await subject(null, 'anon')
  await assert.rejects(add('Anonymous cannot post'), err => err.code === '42501')
  assert.equal((await query('select body from public.arnite_comments')).length, 7)
  await subject(null,'postgres')
  assert.deepEqual(await query("select body from public.arnite_comments where body='Legacy shit'"), [{ body: 'Legacy shit' }])
  await assert.rejects(query("update public.arnite_comments set body='FUCK' where body='Great article!'"), err => err.code === 'PT422')
})
