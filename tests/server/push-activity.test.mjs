import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { deviceAuthSchema } from '../helpers/device-auth-schema.mjs'

const OWNER = '10000000-0000-4000-8000-000000000100'
const ADMIN = '10000000-0000-4000-8000-000000000101'
const MEMBER = '10000000-0000-4000-8000-000000000102'
const LEGACY = '10000000-0000-4000-8000-000000000103'
const PUSH = '10000000-0000-4000-8000-000000000104'
const NEXT_PUSH = '10000000-0000-4000-8000-000000000105'
const DRAFT = '10000000-0000-4000-8000-000000000106'
const MAIL = '10000000-0000-4000-8000-000000000107'
const MAIL_RECIPIENT = '10000000-0000-4000-8000-000000000108'
const OLD_MAIL = '10000000-0000-4000-8000-000000000109'
const MAIL_EXPIRED = '10000000-0000-4000-8000-000000000110'
const PUSH_DEST = 'https://fcm.googleapis.com/fcm/send/FixturePrivateEndpoint'

test('owner activity has versioned authorization, safe aggregates, no fabricated history, and rolls out without blocking push', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
    ${deviceAuthSchema}
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    grant usage on schema auth to anon, authenticated;
  `)
  const directory = 'supabase/migrations/'
  for (const filename of (await readdir(directory)).filter(x => x.endsWith('.sql')).sort()) {
    if (filename.endsWith('_arnite_owner_notification_activity.sql')) {
      await db.query("insert into arnite_private.push_broadcasts(id,created_at) values($1,now()-interval '12 hours')",[LEGACY])
    }
    await db.exec(await readFile(directory + filename, 'utf8'))
  }
  const row = async (sql, values=[]) => (await db.query(sql, values)).rows[0]
  const report = async () => (await row('select public.arnite_owner_notification_activity() as logs')).logs
  const write = async (actor, req, attempted=1, accepted=1) => (await row(
    'select public.arnite_record_push_activity($1,$2,$3,$4,0,0,0) as stored', [actor,req,attempted,accepted])).stored
  async function role(name, user='') {
    await db.exec('reset role; set role ' + name)
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user])
  }
  const denied = error => error.code === '42501'
  for (const id of [OWNER, ADMIN, MEMBER]) await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@test.invalid'])
  await db.query("update public.arnite_profiles set role='owner' where id=$1",[OWNER])
  await db.query("update public.arnite_profiles set role='admin' where id=$1",[ADMIN])
  await db.query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values ($1,(select current_version from arnite_private.account_policy_config))", [ADMIN])
  await role('anon'); await assert.rejects(report(),denied)
  await role('authenticated',ADMIN); await assert.rejects(report(),denied)
  await role('authenticated',MEMBER); await assert.rejects(report(),denied)
  await role('authenticated',OWNER); await assert.rejects(report(),denied)
  await assert.rejects(write(OWNER,PUSH),denied)
  await assert.rejects(db.query('select * from arnite_private.push_activity'),denied)

  await db.exec('reset role')
  for (const id of [OWNER, MEMBER]) await db.query("insert into public.arnite_account_acknowledgments(user_id,policy_version) values ($1,(select current_version from arnite_private.account_policy_config))", [id])
  await role('authenticated',OWNER)
  assert.deepEqual(await report(), [], 'legacy guard rows do not become history')
  await role('service_role')
  await assert.rejects(write(ADMIN,PUSH),denied)
  assert.equal(await write(OWNER,PUSH),false,'cannot fabricate a record without an actual claim')
  await db.query("select public.arnite_push_subscription($1,'add',$2,$3,$4)",[MEMBER,PUSH_DEST,'A'.repeat(87),'Q'.repeat(22)])
  const claim = (await db.query('select * from public.arnite_claim_push_broadcast($1,$2)',[OWNER,PUSH])).rows
  assert.equal(claim.length,1)
  await assert.rejects(db.query('select * from public.arnite_claim_push_broadcast($1,$2)',[OWNER,PUSH]),error=>error.code==='PT409')
  await role('authenticated',OWNER)
  const started = await report()
  assert.equal(started.length,1)
  assert.equal(started[0].channel,'browser')
  assert.equal(started[0].state,'unconfirmed')
  assert.equal(started[0].attempted,null)
  await role('service_role')
  await assert.rejects(write(OWNER,PUSH,1,2),error=>error.code==='23514')
  assert.equal(await write(OWNER,PUSH),true)
  assert.equal(await write(OWNER,PUSH),false,'first confirmed outcomes cannot be overwritten')
  await assert.rejects(report(),denied)

  await db.exec('reset role')
  for (const [id, approved, duration] of [[DRAFT, null, 0],[MAIL, 'current', 0],[OLD_MAIL,'past',32],[MAIL_EXPIRED,'expired',2]]) {
    await db.query(`
      insert into arnite_newsletter.campaigns(id,owner_id,category,subject,message,sender,postal,approved_at,expires_at)
      values($1,$2,'newsletter','Private Subject reader@test.invalid','Private content','owner@test.invalid','Private mailing address',
        case when $3::text is null then null else now() - ($4::int * interval '1 day') end,
        case when $3::text='current' then now()+interval '12 hours' else now()-interval '1 hour' end)
    `,[id,OWNER,approved,duration])
  }
  await db.query("insert into arnite_newsletter.members(id,email) values($1,'recipient@test.invalid')",[MAIL_RECIPIENT])
  await db.query("insert into arnite_newsletter.deliveries(campaign_id,member_id,consent_at,state,attempts,provider_id) values($1,$2,now(),'accepted',1,'provider-private-receipt'),($3,$2,now(),'pending',0,null)",[MAIL,MAIL_RECIPIENT,MAIL_EXPIRED])
  await db.exec("update arnite_private.push_broadcasts set created_at=now()-interval '10 minutes'")
  await db.exec('alter table arnite_private.push_activity add constraint fixture_storage_failure check (attempted is not null) not valid')
  await role('service_role')
  assert.equal((await db.query('select * from public.arnite_claim_push_broadcast($1,$2)',[OWNER,NEXT_PUSH])).rows.length,1,
    'log insert failure must not roll back the broadcast guard')
  await assert.rejects(db.query('select * from public.arnite_claim_push_broadcast($1,$2)',[OWNER,NEXT_PUSH]),error=>error.code==='PT409')
  await role('authenticated',OWNER)
  const logs = await report()
  assert.equal(logs.length,3)
  assert.deepEqual(Object.keys(logs[0]).sort(),['at','attempted','accepted','channel','cleanup_failed','expired','failed','pending','skipped','state'].sort())
  const browser = logs.find(x => x.channel === 'browser')
  assert.deepEqual([browser.state,browser.attempted,browser.accepted],['recorded',1,1])
  const delivered = logs.find(x => x.channel === 'newsletter' && x.state === 'recorded')
  assert.deepEqual([delivered.attempted,delivered.accepted,delivered.pending],[1,1,0])
  const unfinished = logs.find(x => x.state === 'ended_pending')
  assert.deepEqual([unfinished.attempted,unfinished.accepted,unfinished.pending],[0,0,1])
  assert.doesNotMatch(JSON.stringify(logs),/private|@test.invalid|https:\/\/|10000000/i)

  await db.exec('reset role')
  await db.exec("update arnite_private.account_policy_config set current_version='2099-01-01'")
  await role('authenticated',OWNER)
  await assert.rejects(report(),denied,'older policy acknowledgment does not authorize this report')
})
