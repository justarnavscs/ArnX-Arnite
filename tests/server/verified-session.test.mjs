import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { pushHandler } from '../../api/push.mjs'

const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
const [owner, viewer, unconfirmed, ownerSession, viewerSession, unconfirmedSession, requestId] =
  Array.from({length:7}, (_,i)=>uid(i+1))

test('private data requires a confirmed identity, live session and the existing role/policy rules', async t => {
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key,email text,email_confirmed_at timestamptz,
      raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz);
    create table auth.sessions (id uuid primary key,user_id uuid,not_after timestamptz);
    create table auth.audit_log_entries (id uuid primary key,instance_id uuid, payload jsonb,created_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    create function auth.jwt() returns jsonb language sql stable as
      'select nullif(current_setting(''request.jwt.claims'', true), '''')::jsonb';
    grant usage on schema auth to anon, authenticated;
  `)
  for (const name of (await readdir('supabase/migrations')).filter(x=>x.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/'+name,'utf8'))
  }
  const rows = async (sql,args)=>(await db.query(sql,args)).rows
  const noAccess = error => error.code==='42501'
  const status = async actor=>(await rows('select public.arnite_verified_api_session($1) as ok',[actor]))[0].ok
  const browse = async ()=>(await rows('select title from public.arnite_posts order by title')).map(p=>p.title)
  const directory = async ()=>(await rows('select id from public.arnite_profiles order by id')).map(p=>p.id)
  const history = ()=>rows('select public.arnite_owner_notification_activity()')
  const activity = actor=>rows('select public.arnite_security_activity($1,true)',[actor])
  const edit = ()=>rows("insert into public.arnite_posts(title,summary,body_html) values('Another draft','Brief','Text')")
  for (const [user,sid] of [[owner,ownerSession],[viewer,viewerSession],[unconfirmed,unconfirmedSession]]) {
    await rows('insert into auth.users(id,email,email_confirmed_at) values($1,$2,$3)',[user,user+'@test.example',
      user===unconfirmed ? null : new Date().toISOString()])
    if (user===unconfirmed) await rows("insert into public.arnite_profiles(id,email,display_name) values($1,$2,'Test admin')",[user,user+'@test.example'])
    await rows("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[user])
    await rows('insert into auth.sessions values($1,$2,null)',[sid,user])
  }
  await rows("update public.arnite_profiles set role='owner' where id=$1",[owner])
  await rows("update public.arnite_profiles set role='viewer' where id=$1",[viewer])
  await rows("update public.arnite_profiles set role='admin' where id=$1",[unconfirmed])
  await rows("insert into public.arnite_posts(title,summary,body_html,published) values ('Draft','Summary','Body',false),('Public','Summary','Body',true)")
  await db.exec("update arnite_private.private_session_rollout set enforce_verified_session=true; update arnite_private.account_policy_config set enforce_account_access=true")
  const setActor = async (actor,sid,extra={}) => {
    await db.exec('reset role; set role authenticated')
    const claims = { sub:actor,session_id:sid,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,...extra }
    await rows("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[actor,JSON.stringify(claims)])
  }
  await db.exec('set role anon')
  assert.deepEqual(await browse(),['Public'])
  await assert.rejects(history(),noAccess)
  await assert.rejects(status(owner),noAccess)

  await setActor(owner,ownerSession)
  assert.deepEqual(await browse(),['Draft','Public'])
  assert.deepEqual(await directory(),[owner,viewer,unconfirmed])
  assert.equal(await status(owner),true)
  assert.equal(await status(viewer),false)
  await history()
  await activity(owner)

  await setActor(viewer,viewerSession)
  assert.deepEqual(await directory(),[viewer])
  assert.deepEqual(await browse(),['Public'])
  assert.equal(await status(viewer),true)
  await assert.rejects(history(),noAccess)
  await assert.rejects(activity(viewer),noAccess)
  await assert.rejects(edit(),noAccess)

  for (const [actor,sid,patch] of [[unconfirmed,unconfirmedSession,{}],[owner,viewerSession,{}],[owner,null,{}],
    [owner,ownerSession,{is_anonymous:true}], [owner,ownerSession,{client_id:'third-party'}],
    [owner,ownerSession,{exp:Math.floor(Date.now()/1000)-1}]]) {
    await setActor(actor,sid,patch)
    assert.equal(await status(actor),false)
    assert.deepEqual(await directory(),[])
    assert.deepEqual(await browse(),['Public'])
    await assert.rejects(history(),noAccess)
    await assert.rejects(edit(),noAccess)
  }

  await db.exec('reset role')
  await rows("update auth.sessions set not_after=statement_timestamp()-interval '1 second' where id=$1",[ownerSession])
  await setActor(owner,ownerSession)
  assert.equal(await status(owner),false)
  await assert.rejects(activity(owner),noAccess)
  await db.exec('reset role')
  await rows('update auth.sessions set not_after=null where id=$1',[ownerSession])
  await rows("update auth.users set banned_until=statement_timestamp()+interval '1 hour' where id=$1",[owner])
  await setActor(owner,ownerSession)
  assert.equal(await status(owner),false)
  await db.exec('reset role')
  await rows('update auth.users set banned_until=null where id=$1',[owner])
  await rows('delete from public.arnite_account_acknowledgments where user_id=$1',[owner])
  await setActor(owner,ownerSession)
  assert.equal(await status(owner),true)
  assert.deepEqual(await directory(),[owner])
  assert.deepEqual(await browse(),['Public'])
  await assert.rejects(history(),noAccess)
  await rows("insert into public.arnite_account_acknowledgments(user_id,policy_version) values($1,'2026-12-14')",[owner])
  await db.exec('reset role')
  await rows('delete from auth.sessions where id=$1',[ownerSession])
  await setActor(owner,ownerSession)
  assert.equal(await status(owner),false)
  assert.deepEqual(await directory(),[])
  assert.deepEqual(await browse(),['Public'])
  await assert.rejects(edit(),noAccess)
  await assert.rejects(activity(owner),noAccess)
})

test('a protected browser push refuses an unverified session before claiming any send', async () => {
  const seen = []
  let liveClaims = false
  const auth = { getUser: async ()=>({data:{user:{id:owner}}}),
    getClaims: async()=>({data:{claims:{
      sub:owner,role:'authenticated',aud:'authenticated',session_id:liveClaims ? ownerSession : null,
    }}}) }
  const backend = { auth, from: ()=>({select(){return this},eq(){return this},
    maybeSingle:async()=>({data:{role:'owner'}})}),
  rpc: async name=>{ seen.push(name); return {data:[]} } }
  const origin = 'https://www.arnite.me'
  const req = {method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer fixture'},
    body:{action:'broadcast', kind:'update',title:'Fixture',body:'Test update',requestId}}
  async function request(enabled) {
    const report = {}
    const res = { setHeader(){}, status(n){report.status=n;return this}, json(value){report.value=value} }
    liveClaims = enabled
    const handle = pushHandler({backend,settings:{origin,vapid:{publicKey:'fixture'}},strictSessionEnabled:true})
    await handle(req,res)
    return report
  }
  assert.equal((await request(false)).status,403)
  assert.deepEqual(seen,[])
  assert.equal((await request(true)).status,200)
  assert.equal(seen[0],'arnite_claim_session_push_broadcast')
})
