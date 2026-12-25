import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import route,{createAuditMirrorRoute,auditReaderConfig} from '../../api/private-audit-mirror.mjs'
import {signFixtureRequest,verifyFixtureResponse} from '../../prototypes/private-audit-mirror/protocol.mjs'
const routeUrl='https://www.arnite.me/api/private-audit-mirror'
const project='a'.repeat(20),key='b'.repeat(64),password='synthetic-not-a-real-password-value'
const env={VERCEL_ENV:'production',ARNITE_AUDIT_MIRROR_ENABLED:'true',ARNITE_AUDIT_PROJECT_REF:project,VITE_SUPABASE_URL:'https://'+project+'.supabase.co',ARNITE_AUDIT_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com',ARNITE_AUDIT_PULL_KEY:key,ARNITE_AUDIT_READER_PASSWORD:password}
const query=()=>({v:1,lane:'admin',after:0,limit:10,nonce:randomUUID(),at:Date.now()})
const request=(q,k=key)=>{const signed=signFixtureRequest(k,q);return new Request(routeUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Arnite-Mirror-Signature':signed.signature},body:signed.body})}
test('deployed-shaped entrypoint and credential contract fail closed without DB access',async()=>{
 const conf=auditReaderConfig(env)
 assert.equal(conf.connection.username,'arnite_audit_reader.'+project)
 assert.equal(conf.connection.ssl,'verify-full')
 assert.equal(conf.connection.port,6543)
 assert.equal(conf.connection.prepare,false)
 for(const changes of [{VERCEL_ENV:'preview'},{ARNITE_AUDIT_MIRROR_ENABLED:'false'},{ARNITE_AUDIT_POOLER_HOST:'aws-0.pooler.supabase.com.evil.test'},{ARNITE_AUDIT_PROJECT_REF:'x'.repeat(20)},{ARNITE_AUDIT_PULL_KEY:'secret'},{ARNITE_AUDIT_READER_PASSWORD:'short'}])assert.equal(auditReaderConfig({...env,...changes}),null)
 assert.equal((await route.fetch(new Request(routeUrl))).status,404)
 let connects=0
 const fetch=createAuditMirrorRoute({env,connect:()=>{connects++;throw Error('unreachable')}})
 assert.equal((await fetch(request(query(),'c'.repeat(64)))).status,403)
 assert.equal((await fetch(new Request(routeUrl))).status,404)
 assert.equal(connects,0)
 assert.equal((await fetch(request(query()))).status,503)
 assert.equal(connects,1)
})
test('actual route entrypoint with exact reader SQL role only, fake data and no edit authority',async t=>{
 const db=new PGlite()
 t.after(()=>db.close())
 await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
 create schema arnite_private;
 create table arnite_private.general_moderation_audit(request_id uuid primary key,actor_id uuid not null,target_id uuid not null,operation text not null,phase text not null,requested_at timestamptz not null default statement_timestamp(),confirmed_at timestamptz);`)
 for(const path of ['arnite_private_audit_v1','arnite_private_audit_source_mirror','arnite_private_audit_reader_role'])await db.exec(await readFile('supabase/proposals/'+path+'.sql','utf8'))
 assert.equal((await db.query("select rolcanlogin from pg_roles where rolname='arnite_audit_reader'")).rows[0].rolcanlogin,false)
 await db.exec('update arnite_audit_v1.config set enabled=true')
 await db.query('update arnite_audit_v1.mirror_config set enabled=true,ref_key=$1',[Buffer.alloc(32,99)])
 const actor=randomUUID(),target=randomUUID(),rid=randomUUID()
 await db.query("insert into arnite_private.general_moderation_audit(request_id,actor_id,target_id,operation,phase)values($1,$2,$3,'banned','prepared')",[rid,actor,target])
 // Synthetic only: activate this isolated role and simulate exact session identity.
 await db.exec('alter role arnite_audit_reader login; set session authorization arnite_audit_reader')
 for(const sql of [
  'select * from arnite_audit_v1.events','select * from arnite_audit_v1.mirror_config',
  'select * from arnite_private.general_moderation_audit',
  'delete from arnite_audit_v1.events',
  'truncate arnite_audit_v1.mirror_ordinals',
  "select arnite_audit_v1.append_event('account',gen_random_uuid(),'signup','confirmed',statement_timestamp(),null,null)"
 ])await assert.rejects(db.query(sql),e=>e.code==='42501')
 let count=0,closed=0
 const fetch=createAuditMirrorRoute({env,connect:config=>{
  assert.equal(config.username,'arnite_audit_reader.'+project);assert.equal(config.ssl,'verify-full')
  count++;return {begin:async fn=>{await db.exec('begin');try{const result=await fn({unsafe:async(sql,params=[])=>((await db.query(sql,params)).rows)});await db.exec('commit');return result}catch(err){await db.exec('rollback');throw err}},end:async()=>{closed++}}
 }})
 const q=query();const response=await fetch(request(q))
 assert.equal(response.status,200)
 assert.equal(response.headers.get('Cache-Control'),'no-store, max-age=0')
 assert.equal(response.headers.get('X-Robots-Tag'),'noindex, nofollow, noarchive')
 const body=await response.text()
 const items=verifyFixtureResponse(key,q,{status:200,body,signature:response.headers.get('X-Arnite-Mirror-Signature')})
 assert.equal(items[0].kind,'ban')
 assert.doesNotMatch(body,new RegExp(actor+'|'+target+'|'+rid))
 assert.equal((await fetch(request(q))).status,409)
 assert.equal(count,2);assert.equal(closed,2)

})

test('exact authenticated scoped identity and transaction deadlines are rechecked before each reader RPC',async()=>{
 const valid={role:'arnite_audit_reader',session_role:'arnite_audit_reader',rolcanlogin:true,rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolinherit:false,rolreplication:false,rolbypassrls:false}
 const trace=[];let identity=valid,closeCount=0,fail=null,changeAfterClaim=false
 const fetch=createAuditMirrorRoute({env,connect:()=>({begin:async fn=>fn({unsafe:async sql=>{trace.push(sql);if(fail&&sql.includes(fail))throw Error('synthetic timeout');if(sql.startsWith('select current_user'))return [identity];if(sql.includes('claim_mirror_nonce')){if(changeAfterClaim)identity={...valid,session_role:'postgres'};return [{claimed:true}]}return [{events:[]}]} }),end:async()=>{closeCount++}})})
 assert.equal((await fetch(request(query()))).status,200)
 assert.equal(trace.length,8)
 for(let i=0;i<8;i+=4){assert.match(trace[i],/statement_timeout='3s'/);assert.match(trace[i+1],/lock_timeout='2s'/);assert.match(trace[i+2],/current_user.*session_user/)}
 for(const patch of [{role:'postgres'},{session_role:'postgres'},{rolcanlogin:false},{rolsuper:true},{rolinherit:true},{rolbypassrls:true}]){
  identity={...valid,...patch};trace.length=0
  assert.equal((await fetch(request(query()))).status,503)
  assert.equal(trace.length,3)
 }
 identity=valid;trace.length=0;changeAfterClaim=true
 assert.equal((await fetch(request(query()))).status,503)
 assert.equal(trace.length,7);assert.equal(trace.some(x=>x.includes('read_mirror_projection')),false)
 identity=valid;changeAfterClaim=false;trace.length=0;fail='lock_timeout'
 assert.equal((await fetch(request(query()))).status,503);assert.equal(trace.length,2)
 assert.equal(closeCount,9)
})
