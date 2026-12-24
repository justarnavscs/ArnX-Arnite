import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { deviceAuthSchema } from '../helpers/device-auth-schema.mjs'

const uuid = (n) => '00000000-1000-4000-8000-' + n.toString().padStart(12, '0')
const [owner, other, current, remote, remoteNext, external, expired, unrelated, oauthClient] = Array.from({ length: 9 }, (_, i) => uuid(i + 1))
const denied = (e) => e.code === '42501'
const inputError = (e) => e.code === '22023'

test('device RPCs enforce account, actual session and policy; delete only other first-party sessions with refresh tokens', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    ${deviceAuthSchema}
    grant usage on schema public, auth to anon, authenticated, service_role;
  `)
  for (const path of (await readdir('supabase/migrations')).filter(x => x.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/' + path, 'utf8'))
  }
  const rows = (sql, args) => db.query(sql, args).then(x => x.rows)
  const as = async (role, actor, session, extra = {}) => {
    await db.exec('reset role')
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [actor || '', JSON.stringify({ session_id: session, ...extra })])
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated')
  }
  const add = async (actor, id, agent, expires = null, client = null) => {
    await db.query("insert into auth.sessions(id,user_id,user_agent,not_after,oauth_client_id,created_at) values($1,$2,$3,$4,$5,'2026-12-16T03:45:17Z')",[id,actor,agent,expires,client])
    await db.query('insert into auth.refresh_tokens(session_id) values($1)',[id])
  }
  for (const actor of [owner,other]) await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[actor,actor+'@example.test'])
  await add(owner,current,'Mozilla/5.0 (Android) Chrome/158.0')
  await add(owner,remote,'mozilla/5.0 (windows) firefox/150.0 <untrusted-device-model>')
  await add(owner,remoteNext,null)
  await add(owner,external,'Safari/1.0',null,oauthClient)
  await add(owner,expired,'Chrome/158.0','2000-01-01')
  await add(other,unrelated,'Mozilla/5.0 (Linux) Chrome/158.0')
  await db.query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[owner])

  const list = (actor = owner) => rows('select * from public.arnite_list_device_sessions($1)',[actor])
  const end = (target, actor = owner, source = current) => rows('select public.arnite_end_device_session($1,$2,$3) as ended',[actor,source,target])
  const endOthers = (actor = owner, source = current) => rows('select public.arnite_end_other_device_sessions($1,$2) as ended',[actor,source])

  await as('anon', null, null)
  await assert.rejects(list(),denied)
  await as('authenticated',owner,current,{ is_anonymous: true })
  await assert.rejects(list(),denied)
  await as('authenticated',owner,expired)
  await assert.rejects(list(),denied)
  await as('authenticated',owner,current)
  await assert.rejects(rows('select user_agent from auth.sessions'),denied)
  await assert.rejects(list(other),denied)
  await assert.rejects(end(unrelated,other),denied)
  await assert.rejects(endOthers(other),denied)
  await assert.rejects(endOthers(owner,remote),denied)
  await assert.rejects(end(current),inputError)
  await assert.rejects(end(null),inputError)
  const sessions = await list()
  assert.equal(sessions.length,3)
  assert.deepEqual(sessions[0],{session_id:current,current_device:true,browser:'Chrome',platform:'Android',signed_in_at:new Date('2026-12-16T03:45:00Z')})
  assert.match(JSON.stringify(sessions), /Firefox/)
  assert.doesNotMatch(JSON.stringify(sessions), /untrusted-device-model|user_agent|refresh_token|\bip\b/)
  for (const hidden of [external,expired,unrelated]) assert.equal(sessions.some(x=>x.session_id===hidden),false)
  assert.deepEqual(await end(unrelated),[{ended:0}])
  assert.deepEqual(await end(external),[{ended:0}])
  assert.deepEqual(await end(remote),[{ended:1}])
  await db.exec('reset role')
  assert.deepEqual(await rows('select id from auth.sessions where id=$1',[remote]),[])
  assert.deepEqual(await rows('select id from auth.refresh_tokens where session_id=$1',[remote]),[])

  await as('authenticated',owner,remote)
  await assert.rejects(list(),denied)
  await assert.rejects(endOthers(owner,remote),denied)
  await as('authenticated',owner,external)
  await assert.rejects(list(),denied)
  await as('authenticated',other,unrelated)
  await assert.rejects(list(other),denied)
  await assert.rejects(endOthers(other,unrelated),denied)
  await as('authenticated',owner,'not-a-valid-uuid')
  await assert.rejects(list(),denied)
  await as('authenticated',owner,current)
  assert.deepEqual(await endOthers(),[{ended:2}])
  assert.deepEqual((await list()).map(x=>x.session_id),[current])
  for (let i = 0; i < 6; i++) assert.deepEqual(await endOthers(),[{ended:0}])
  await assert.rejects(endOthers(), e => e.code === 'PT429')
  await db.exec('reset role')
  assert.deepEqual((await rows('select id from auth.sessions order by id')).map(x=>x.id),[current,external,unrelated])
  assert.deepEqual((await rows('select session_id from auth.refresh_tokens order by session_id')).map(x=>x.session_id),[current,external,unrelated])
})
