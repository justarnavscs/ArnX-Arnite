import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { generateKeyPairSync, sign } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { checkpointBytes, verifySegment } from '../helpers/audit-segment-verifier.mjs'
const proposal = 'supabase/proposals/arnite_private_audit_v1.sql'
const call = 'select arnite_audit_v1.append_event($1,$2,$3,$4,$5,$6,$7) as result'
const params = ['moderation','00000000-0000-4000-8000-000000000001','ban','prepared','2026-01-01T00:00:00Z','a'.repeat(64),'b'.repeat(64)]
const select = "select seq::integer, payload, encode(prev_hash,'hex') prev_hash, encode(event_hash,'hex') event_hash from arnite_audit_v1.events order by seq"
const denied = error => error.code === '42501'
test('disabled audit projection, fixture-only narrow append, ACL and signed segment', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin; create role fixture_writer nologin')
  await db.exec(await readFile(proposal,'utf8'))
  await assert.rejects(db.query(call,params),denied)
  for (const role of ['anon','authenticated','service_role','fixture_writer']) {
    await db.exec('reset role; set role '+role)
    await assert.rejects(db.query(call,params),denied)
    await assert.rejects(db.query(select),denied)
  }
  await db.exec('reset role')
  // Synthetic only: explicit activation and a narrow EXECUTE grant to fixture writer.
  await db.exec("update arnite_audit_v1.config set enabled=true; grant usage on schema arnite_audit_v1 to fixture_writer; grant execute on function arnite_audit_v1.append_event(text,uuid,text,text,timestamptz,text,text) to fixture_writer; set role fixture_writer")
  const first=(await db.query(call,params)).rows[0].result
  assert.equal(first.seq,1)
  assert.deepEqual((await db.query(call,params)).rows[0].result,first)
  const mismatch=[...params]; mismatch[2]='suspend'
  await assert.rejects(db.query(call,mismatch),e=>e.code==='23505')
  const raw=[...params]; raw[5]='private@example.test'
  await assert.rejects(db.query(call,raw),e=>e.code==='22023')
  const confirm=[...params]; confirm[3]='confirmed'
  assert.equal((await db.query(call,confirm)).rows[0].result.seq,2)
  const invalid=[...params]; invalid[1]='00000000-0000-4000-8000-000000000002';invalid[2]='login'
  await assert.rejects(db.query(call,invalid),e=>e.code==='23514')
  const signup=['account','00000000-0000-4000-8000-000000000003','signup','confirmed',params[4],null,params[6]]
  assert.equal((await db.query(call,signup)).rows[0].result.seq,3)
  for (const statement of [select,'update arnite_audit_v1.events set kind=kind','delete from arnite_audit_v1.events','truncate arnite_audit_v1.events','insert into arnite_audit_v1.events(seq) values(4)'])await assert.rejects(db.query(statement),denied)
  await db.exec('reset role')
  for (const statement of ['update arnite_audit_v1.events set kind=kind','delete from arnite_audit_v1.events','truncate arnite_audit_v1.events']) await assert.rejects(db.query(statement),denied)
  const rows=(await db.query(select)).rows
  assert.deepEqual(rows.map(r=>r.seq),[1,2,3])
  assert.doesNotMatch(JSON.stringify(rows),/private@example|password|otp|seed/)
  const { privateKey,publicKey }=generateKeyPairSync('ed25519')
  const trusted={stream:'synthetic',last:0,head:'0'.repeat(64)}
  const checkpoint={stream:'synthetic',first:1,last:3,previous:trusted.head,head:rows[2].event_hash,at:'2026-01-01T00:01:00Z'}
  const signature=sign(null,checkpointBytes(checkpoint),privateKey)
  const input={rows,checkpoint,signature,publicKey,trusted}
  assert.equal(verifySegment(input),true)
  assert.equal(verifySegment({...input,rows:[rows[1],rows[0],rows[2]]}),false)
  assert.equal(verifySegment({...input,rows:rows.slice(0,2)}),false)
  assert.equal(verifySegment({...input,rows:[{...rows[0],payload:rows[0].payload.replace('prepared','confirmed')},...rows.slice(1)]}),false)
  assert.equal(verifySegment({...input,checkpoint:{...checkpoint,head:'a'.repeat(64)}}),false)
  assert.equal(verifySegment({...input,publicKey:generateKeyPairSync('ed25519').publicKey}),false)
  assert.equal(verifySegment({...input,trusted:{...trusted,last:3,head:checkpoint.head}}),false)
  await db.exec('update arnite_audit_v1.config set enabled=false; set role fixture_writer')
  await assert.rejects(db.query(call,params),denied)
})
