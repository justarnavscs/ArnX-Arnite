import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createHmac, randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { signFixtureRequest, verifyFixtureResponse } from '../../prototypes/private-audit-mirror/protocol.mjs'
import { createMirrorHttp } from '../../prototypes/private-audit-mirror/http.mjs'
const actor='00000000-0000-4000-8000-000000000001'
const target='00000000-0000-4000-8000-000000000002'
const hmacKey='a'.repeat(64)
const refKey=Buffer.alloc(32,91)
const claim='select arnite_audit_v1.claim_mirror_nonce($1) as claimed'
const projection='select arnite_audit_v1.read_mirror_projection($1,$2,$3) as events'
const source=(db,id,kind)=>db.query("insert into arnite_private.general_moderation_audit(request_id,actor_id,target_id,operation,phase) values($1,$2,$3,$4,'prepared')",[id,actor,target,kind])
test('actual trusted source -> immutable indexed lanes -> authenticated mirror; disabled and replay boundaries',async t=>{
 const db=new PGlite()
 t.after(()=>db.close())
 await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin; create role fixture_reader nologin;
 create schema arnite_private;
 create table arnite_private.general_moderation_audit(request_id uuid primary key,actor_id uuid not null,target_id uuid not null,operation text not null,phase text not null,requested_at timestamptz not null default statement_timestamp(),confirmed_at timestamptz);`)
 await db.exec(await readFile('supabase/proposals/arnite_private_audit_v1.sql','utf8'))
 await db.exec(await readFile('supabase/proposals/arnite_private_audit_source_mirror.sql','utf8'))
 await source(db,randomUUID(),'banned')
 assert.equal((await db.query('select count(*)::integer n from arnite_audit_v1.events')).rows[0].n,0)
 assert.equal((await db.query(claim,[randomUUID()])).rows[0].claimed,false)
 await assert.rejects(db.query(projection,['admin',0,10]),e=>e.code==='42501')
 await db.exec('update arnite_audit_v1.config set enabled=true')
 await db.query('update arnite_audit_v1.mirror_config set enabled=true,ref_key=$1',[refKey])
 const id=randomUUID(); await source(db,id,'suspended')
 await db.query("select arnite_audit_v1.append_event('account',$1,'signup','confirmed',statement_timestamp(),null,null)",[randomUUID()])
 await db.query("select arnite_audit_v1.append_event('staff_auth',$1,'login','confirmed',statement_timestamp(),null,null)",[randomUUID()])
 await db.query("update arnite_private.general_moderation_audit set phase='confirmed',confirmed_at=statement_timestamp() where request_id=$1",[id])
 for(const role of ['anon','authenticated','service_role']){
  await db.exec('reset role; set role '+role)
  await assert.rejects(db.query(projection,['admin',0,10]),e=>e.code==='42501')
  await assert.rejects(db.query(claim,[randomUUID()]),e=>e.code==='42501')
 }
 await db.exec('reset role; grant usage on schema arnite_audit_v1 to fixture_reader; grant execute on function arnite_audit_v1.claim_mirror_nonce(uuid),arnite_audit_v1.read_mirror_projection(text,bigint,integer) to fixture_reader; set role fixture_reader')
 await assert.rejects(db.query('select * from arnite_audit_v1.events'),e=>e.code==='42501')
 await assert.rejects(db.query('select * from arnite_audit_v1.mirror_config'),e=>e.code==='42501')
 const url='https://www.arnite.me/api/private-audit-mirror'
 const http=createMirrorHttp({enabled:true,key:hmacKey,claimNonce:async nonce=>(await db.query(claim,[nonce])).rows[0].claimed,readProjection:async q=>(await db.query(projection,[q.lane,q.after,q.limit])).rows[0].events})
 const pull=async ({body,signature})=>{
  const res=await http(new Request(url,{method:'POST',headers:{'Content-Type':'application/json','X-Arnite-Mirror-Signature':signature},body}))
  assert.equal(res.headers.get('Cache-Control'),'no-store, max-age=0')
  return {status:res.status,body:await res.text(),signature:res.headers.get('X-Arnite-Mirror-Signature')}
 }
 assert.equal((await createMirrorHttp({enabled:false})(new Request(url))).status,404)
 assert.equal((await http(new Request(url+'?secret=no'))).status,404)
 assert.equal((await http(new Request(url,{method:'POST',headers:{'Content-Type':'text/plain'},body:'hello'}))).status,415)
 assert.equal((await http(new Request(url,{method:'POST',headers:{'Content-Type':'application/json','X-Arnite-Mirror-Signature':'a'.repeat(64)},body:'x'.repeat(1025)}))).status,413)
 const q={v:1,lane:'admin',after:0,limit:1,at:Date.now(),nonce:randomUUID()}
 const req=signFixtureRequest(hmacKey,q)
 const response=await pull(req),events=verifyFixtureResponse(hmacKey,q,response)
 assert.equal(response.status,200)
 assert.equal(events[0].at>0,true)
 assert.equal(events[0].seq,1)
 assert.equal(events[0].phase,'prepared')
 assert.equal(events[0].kind,'suspend')
 assert.equal(events[0].actor,createHmac('sha256',refKey).update('arnite-audit-account-v1:'+actor).digest('hex'))
 assert.doesNotMatch(response.body,new RegExp(actor+'|'+target+'|'+id))
 assert.equal((await pull(req)).status,409)
 const q2={...q,after:1,nonce:randomUUID()}
 const confirm=verifyFixtureResponse(hmacKey,q2,await pull(signFixtureRequest(hmacKey,q2)))
 assert.equal(confirm[0].seq,2)
 assert.equal(confirm[0].phase,'confirmed')
 assert.equal(confirm[0].actor,events[0].actor)
 const q3={...q,lane:'staff',nonce:randomUUID()}
 const staff=verifyFixtureResponse(hmacKey,q3,await pull(signFixtureRequest(hmacKey,q3)))
 assert.equal(staff[0].kind,'login')
 assert.equal(staff[0].seq,1)
 await db.exec('reset role')
 await assert.rejects(db.exec('update arnite_audit_v1.mirror_ordinals set ordinal=ordinal'),e=>e.code==='42501')
 await db.exec('update arnite_audit_v1.mirror_config set enabled=false')
 assert.equal((await pull(signFixtureRequest(hmacKey,{...q,nonce:randomUUID()}))).status,409)
 const n=(await db.query('select count(*)::integer n from arnite_audit_v1.events')).rows[0].n
 await source(db,randomUUID(),'cleared')
 assert.equal((await db.query('select count(*)::integer n from arnite_audit_v1.events')).rows[0].n,n)
})
