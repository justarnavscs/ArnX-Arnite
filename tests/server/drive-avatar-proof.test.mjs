import test from 'node:test'
import assert from 'node:assert/strict'
import {driveAvatarProofGate,runDriveAvatarProof,PROOF_TABLE_GRANT_SQL} from '../../scripts/drive-avatar-hosted-proof.mjs'
import {PGlite} from '@electric-sql/pglite'
import {readFile} from 'node:fs/promises'
const now=Date.parse('2026-12-25T17:40:00Z'), id='00000000-0000-4000-8000-000000000001'
const owner='00000000-0000-4000-8000-000000000002',root='synthetic-root-id',folder='synthetic-folder-id'
const env={VERCEL:'1',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:'a'.repeat(40),ARNITE_DRIVE_AVATAR_CANARY:'true',
 ARNITE_DRIVE_AVATAR_CANARY_COMMIT:'a'.repeat(40),ARNITE_DRIVE_AVATAR_CANARY_UNTIL:'2026-12-25T17:50:00Z',ARNITE_DRIVE_AVATAR_CANARY_MODE:'roundtrip',ARNITE_DRIVE_AVATAR_CANARY_OBJECT:id,
 ARNITE_DRIVE_AVATAR_CANARY_PASSWORD:'a'.repeat(48),VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',
 ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com',ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----',
 ARNITE_DRIVE_AVATAR_ROOT_ID:root,ARNITE_DRIVE_AVATAR_FOLDER_ID:folder,ARNITE_DRIVE_AVATAR_OWNER_ID:owner,ARNITE_DRIVE_AVATAR_SUBJECT:'123456789',
 ARNITE_DRIVE_VAULT_KEY:Buffer.alloc(32,1).toString('base64url'),ARNITE_DRIVE_VAULT_KEY_VERSION:'1',ARNITE_DRIVE_OAUTH_CLIENT_ID:'fixture.apps.googleusercontent.com',ARNITE_DRIVE_OAUTH_CLIENT_SECRET:'synthetic-client-secret'}
test('proof is default-off, exact bounded build only, real flags remain disabled',()=>{
 assert.equal(driveAvatarProofGate({},now),null);const gate=driveAvatarProofGate(env,now)
 assert.equal(gate.cfg.worker.user,'arnite_avatar_drive_proof.abcdefghijklmnopqrst');assert.equal(gate.cfg.worker.port,5432)
 assert.equal(env.ARNITE_DRIVE_AVATAR_PRIMARY,undefined)
 for(const patch of [{VERCEL_ENV:'preview'},{VERCEL_GIT_COMMIT_SHA:'b'.repeat(40)},{ARNITE_DRIVE_AVATAR_CANARY_UNTIL:'2026-12-25T18:01:00Z'},{ARNITE_DRIVE_AVATAR_PRIMARY:'true'},{ARNITE_AVATAR_STORAGE_PROVIDER:'drive'},{ARNITE_DRIVE_AVATAR_CANARY_OBJECT:'other'},{ARNITE_DRIVE_AVATAR_CANARY_PASSWORD:''}])
  assert.throws(()=>driveAvatarProofGate({...env,...patch},now))
})
test('read-only folder check and bounded synthetic upload with finally exact cleanup',async()=>{
 let row={object:id,provider:'drive',phase:'unallocated',fileId:null},events=[],deny=false,cleanupFails=false
 const image=Buffer.alloc(64,1)
 const deps={verify:async()=>events.push('verify'),storage:{probe:async()=>{events.push('probe');return true},put:async key=>{events.push('put');assert.equal(key,'avatars/v1/'+id+'.webp');row.phase='started';if(deny)throw Error('lost response');row.phase='stored'},
 read:async()=>{events.push('read');return image},remove:async key=>{events.push('remove');assert.equal(key,'avatars/v1/'+id+'.webp');if(cleanupFails)throw Error();row.phase='deleted'}},
 mapping:{lookup:async()=>row},claim:async()=>row,reclaim:async()=>row,encode:async()=>image,close:async()=>events.push('close')}
 const log=[],run=(e=env)=>runDriveAvatarProof({env:e,now:()=>now,open:async()=>deps,log:m=>log.push(m)})
 assert.equal(await run({...env,ARNITE_DRIVE_AVATAR_CANARY_MODE:'check',ARNITE_DRIVE_AVATAR_CANARY_OBJECT:''}),true);assert.deepEqual(events,['verify','probe','close'])
 events=[];assert.equal(await run(),true);assert.deepEqual(events,['verify','probe','put','read','remove','close'])
 row.phase='unallocated';deny=true;events=[];assert.equal(await run(),false);assert.deepEqual(events,['verify','probe','put','remove','close']);assert.equal(row.phase,'deleted')
 row.phase='unallocated';cleanupFails=true;assert.equal(await run(),false);assert.ok(log.includes('Drive avatar proof: exact synthetic slot needs cleanup'))
 cleanupFails=false;assert.equal(await run({...env,ARNITE_DRIVE_AVATAR_CANARY_MODE:'cleanup'}),true);assert.equal(row.phase,'deleted')
 assert.ok(log.every(l=>!l.includes(id)&&!l.includes('synthetic-client-secret')))
})
test('private synthetic journal restricts one slot, grants, deadlines and state transitions',async()=>{
 const db=new PGlite()
 try{
  await db.exec(`create schema arnite_private;create role anon;create role authenticated;create role service_role;
  create table arnite_private.avatar_drive_config(singleton boolean,enabled boolean,folder_id text);insert into arnite_private.avatar_drive_config values(true,false,'${folder}');
  create table arnite_private.avatar_files(object_id uuid);
  create function arnite_private.avatar_drive_vault_read(text,text) returns text language sql as $$select 'fixture'$$;
  revoke all on function arnite_private.avatar_drive_vault_read(text,text) from public,anon,authenticated,service_role;`)
  await db.exec(await readFile(new URL('../../supabase/proposals/arnite_drive_avatar_proof.sql',import.meta.url),'utf8'))
  const acl=(await db.query("select has_table_privilege('arnite_avatar_drive_proof','arnite_private.avatar_drive_proof_slot','SELECT') as direct,has_function_privilege('authenticated','arnite_private.avatar_drive_proof_step(uuid,uuid,text,text,text,integer,text)','EXECUTE') as browser,has_function_privilege('arnite_avatar_drive_proof','arnite_private.avatar_drive_proof_step(uuid,uuid,text,text,text,integer,text)','EXECUTE') as proof")).rows[0]
  assert.deepEqual(acl,{direct:false,browser:false,proof:true})
  await db.query("insert into arnite_private.avatar_drive_proof_slot(singleton,object_id,expires_at) values(true,$1,statement_timestamp()+interval '10 minutes')",[id])
  await db.exec('set role arnite_avatar_drive_proof')
  const lease='00000000-0000-4000-8000-000000000003',otherLease='00000000-0000-4000-8000-000000000004'
  const step=async(op,file=null,parent=null,bytes=null,hash=null,object=id,l=lease)=>(await db.query('select arnite_private.avatar_drive_proof_step($1,$2,$3,$4,$5,$6,$7) as obj',[object,l,op,file,parent,bytes,hash])).rows[0].obj
  await assert.rejects(step('lookup',null,null,null,null,owner))
  await step('claim');await assert.rejects(step('claim',null,null,null,null,id,otherLease));await assert.rejects(step('lookup',null,null,null,null,id,otherLease));await assert.rejects(step('reclaim',null,null,null,null,id,otherLease))
  await assert.rejects(step('stored','synthetic-file-id'))
  await assert.rejects(step('reserve','synthetic-file-id','wrong-parent',64,'a'.repeat(64)))
  assert.equal((await step('reserve','synthetic-file-id',folder,64,'a'.repeat(64))).phase,'allocated')
  await assert.rejects(step('reserve','other-file-id',folder,64,'a'.repeat(64)))
  await step('started','synthetic-file-id');await step('stored','synthetic-file-id')
  await assert.rejects(step('deleted','other-file-id'))
  assert.equal((await step('deleted','synthetic-file-id')).phase,'deleted')
  await assert.rejects(step('started','synthetic-file-id'))
 }finally{await db.close()}
})


test('catalog OID proof checks denied schema without granting USAGE or data access',async()=>{
 const db=new PGlite()
 try{
  await db.exec('create schema auth; create table auth.users(id uuid); create role restricted_proof; revoke all on schema auth from public,restricted_proof; set role restricted_proof')
  await assert.rejects(db.query("select has_table_privilege(current_user,\'auth.users\',\'SELECT\')"))
  assert.deepEqual((await db.query(PROOF_TABLE_GRANT_SQL,['auth','users'])).rows,[{granted:false}])
  assert.equal((await db.query(PROOF_TABLE_GRANT_SQL,['auth','missing'])).rows.length,0)
  await assert.rejects(db.query('select * from auth.users'))
  await db.exec('reset role; grant select on auth.users to restricted_proof; set role restricted_proof')
  assert.deepEqual((await db.query(PROOF_TABLE_GRANT_SQL,['auth','users'])).rows,[{granted:true}])
  await assert.rejects(db.query('select * from auth.users'))
 }finally{await db.close()}
})

test('proof stage reports only the fixed allowlist, never provider diagnostic text',async()=>{
 const log=[]
 const deps={verify:async()=>{},storage:{probe:async stage=>{stage('root metadata');stage('secret provider error');throw Error('private token')}},close:async()=>{}}
 const ok=await runDriveAvatarProof({env:{...env,ARNITE_DRIVE_AVATAR_CANARY_MODE:'check',ARNITE_DRIVE_AVATAR_CANARY_OBJECT:''},now:()=>now,open:async()=>deps,log:m=>log.push(m)})
 assert.equal(ok,false);assert.deepEqual(log,['Drive avatar proof: failed phase root metadata'])
})
