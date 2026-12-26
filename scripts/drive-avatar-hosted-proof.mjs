// Explicit build-only owner-approved synthetic Drive proof. No public API routes, no user photos.
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {driveAvatarRuntimeConfig} from '../server/avatars/drive-config.mjs'
import {makeDriveAvatarToken} from '../server/avatars/drive-token.mjs'
import {makePrivateDriveAvatarStorage} from '../server/avatars/drive-storage.mjs'
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const sha=/^[0-9a-f]{40}$/u,iso=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u
const off=v=>v===undefined||v===''||v==='false'
const ensure=ok=>{if(!ok)throw Error('Drive proof denied')}
// Resolving a qualified name as a deliberately restricted role itself requires schema USAGE.
// Catalog OIDs let us check actual table privileges without granting any schema access.
export const PROOF_TABLE_GRANT_SQL="select pg_catalog.has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as granted from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname=$1 and c.relname=$2"
export function driveAvatarProofGate(env,now){
 if(off(env?.ARNITE_DRIVE_AVATAR_CANARY))return null
 const mode=env.ARNITE_DRIVE_AVATAR_CANARY_MODE,commit=env.ARNITE_DRIVE_AVATAR_CANARY_COMMIT,until=env.ARNITE_DRIVE_AVATAR_CANARY_UNTIL
 const id=env.ARNITE_DRIVE_AVATAR_CANARY_OBJECT,expires=iso.test(until??'')?Date.parse(until):NaN
 ensure(env.ARNITE_DRIVE_AVATAR_CANARY==='true'&&env.VERCEL==='1'&&env.VERCEL_ENV==='production'&&
   (!env.VERCEL_TARGET_ENV||env.VERCEL_TARGET_ENV==='production')&&sha.test(commit??'')&&commit===env.VERCEL_GIT_COMMIT_SHA&&
   Number.isSafeInteger(now)&&Number.isFinite(expires)&&expires>now&&expires-now<=20*60*1000&&
   ['check','roundtrip','cleanup'].includes(mode)&&(mode==='check'?off(id):uuid.test(id??''))&&
   ['ARNITE_DRIVE_AVATAR_PRIMARY','ARNITE_DRIVE_AVATAR_HOSTED_PROOF','ARNITE_AVATAR_DRIVE_SCOPED_WORKER'].every(k=>off(env[k]))&&
   (env.ARNITE_AVATAR_STORAGE_PROVIDER===undefined||env.ARNITE_AVATAR_STORAGE_PROVIDER==='blob'))
 // Use shared configuration validation in a detached copy, never mutate live env or route flags.
 const cfg=driveAvatarRuntimeConfig({...env,ARNITE_AVATAR_STORAGE_PROVIDER:'drive',ARNITE_DRIVE_AVATAR_PRIMARY:'true',
   ARNITE_DRIVE_AVATAR_HOSTED_PROOF:'true',ARNITE_AVATAR_DRIVE_SCOPED_WORKER:'true',
   ARNITE_AVATAR_DRIVE_WORKER_PASSWORD:env.ARNITE_DRIVE_AVATAR_CANARY_PASSWORD})
 ensure(cfg)
 cfg.worker={...cfg.worker,port:5432,user:cfg.worker.user.replace(/^arnite_avatar_drive_worker\./,'arnite_avatar_drive_proof.'),application_name:'arnite-drive-proof'}
 return {cfg,id,mode,expires}
}
async function openProof({cfg,id}){
 const [{default:postgres},{default:sharp},{encodeProfilePhoto}]=await Promise.all([import('postgres'),import('sharp'),import('../docs/rollouts/arnite-avatar-provider.mjs')])
 const lease=randomUUID(),w=cfg.worker,sql=postgres({host:w.host,port:w.port,database:w.database,username:w.user,password:w.password,
   ssl:w.ssl,prepare:false,fetch_types:false,max:1,connect_timeout:3,idle_timeout:5,query_timeout:4,cancel_timeout:1,debug:false,onnotice:()=>{}})
 const guarded=fn=>sql.begin(async tx=>{
  await tx`set local statement_timeout='3s'`;await tx`set local lock_timeout='2s'`
  const [r]=await tx`select current_user::text as active,session_user::text as login,rolcanlogin,rolsuper,rolcreaterole,rolcreatedb,rolinherit,rolreplication,rolbypassrls,
   (select count(*)::int from pg_auth_members where member=pg_roles.oid) as memberships from pg_roles where rolname=current_user`
  ensure(r?.active==='arnite_avatar_drive_proof'&&r.login===r.active&&r.rolcanlogin===true&&r.memberships===0&&
   ['rolsuper','rolcreaterole','rolcreatedb','rolinherit','rolreplication','rolbypassrls'].every(k=>r[k]===false))
  return fn(tx)
 })
 const verify=async()=>guarded(async tx=>{
  for(const name of ['auth.users','public.arnite_profiles','arnite_private.avatar_files','arnite_private.drive_oauth_vault','arnite_private.avatar_drive_proof_slot']){
    const [schema,table]=name.split('.')
    const rows=await tx.unsafe(PROOF_TABLE_GRANT_SQL,[schema,table]);ensure(rows.length===1&&rows[0].granted===false)
  }
  const [r]=await tx`select has_function_privilege(current_user,'arnite_private.avatar_drive_vault_read(text,text)','EXECUTE') as vault,
    has_function_privilege(current_user,'arnite_private.avatar_drive_proof_step(uuid,uuid,text,text,text,integer,text)','EXECUTE') as proof,
    has_function_privilege(current_user,'arnite_private.avatar_drive_operation(uuid,uuid,text,uuid)','EXECUTE') as operation,
    has_function_privilege(current_user,'arnite_private.avatar_drive_ref(uuid,text)','EXECUTE') as ref,
    has_function_privilege(current_user,'arnite_private.avatar_drive_reserve(uuid,text,text,integer,text)','EXECUTE') as reserve,
    has_function_privilege(current_user,'arnite_private.avatar_drive_transition(uuid,text,text)','EXECUTE') as transition,
    has_function_privilege(current_user,'public.arnite_avatar_cleanup(text,uuid,uuid)','EXECUTE') as cleanup`
  ensure(r.vault&&r.proof&&!r.operation&&!r.ref&&!r.reserve&&!r.transition&&!r.cleanup)
 })
 const readVault=()=>guarded(async tx=>{
   const rs=await tx`select owner_id,subject,key_version,refresh_ciphertext from arnite_private.avatar_drive_vault_read(${cfg.rootId},${cfg.folderId})`
   ensure(rs.length===1);const r=rs[0];return {owner:r.owner_id,subject:r.subject,keyVersion:r.key_version,ciphertext:r.refresh_ciphertext}
 })
 const step=(object,op,fileId=null,parent=null,bytes=null,digest=null)=>guarded(async tx=>{
   ensure(object===id)
   const rs=await tx`select arnite_private.avatar_drive_proof_step(${object}::uuid,${lease}::uuid,${op}::text,${fileId}::text,${parent}::text,${bytes}::integer,${digest}::text) as obj`
   ensure(rs.length===1);return rs[0].obj
 })
 const mapping={
  lookup:object=>step(object,'lookup'),
  reserve:r=>step(r.object,'reserve',r.fileId,r.parentId,r.bytes,r.hash),
  markStarted:r=>step(r.object,'started',r.fileId),
  confirmStored:r=>step(r.object,'stored',r.fileId),
  confirmDeleted:r=>step(r.object,'deleted',r.fileId),
  confirmNeverWritten:r=>step(r.object,'never')
 }
 const token=makeDriveAvatarToken({readVault,key:cfg.key,keyVersion:cfg.keyVersion,expectedOwner:cfg.owner,expectedSubject:cfg.subject,clientId:cfg.clientId,clientSecret:cfg.clientSecret})
 const storage=makePrivateDriveAvatarStorage({rootId:cfg.rootId,folderId:cfg.folderId,getAccessToken:token,mapping})
 return {verify,storage,mapping,claim:()=>step(id,'claim'),reclaim:()=>step(id,'reclaim'),encode:async()=>encodeProfilePhoto(await sharp({create:{width:64,height:64,channels:3,background:'#315578'}}).png().toBuffer(),'png'),close:()=>sql.end({timeout:1})}
}
export async function runDriveAvatarProof({env=process.env,now=Date.now,open=openProof,log=console.log}={}){
 let gate
 try{gate=driveAvatarProofGate(env,now())}catch{log('Drive avatar proof: invalid gate');return false}
 if(!gate)return true
 let deps,passed=false,clean=true,attempted=false,phase='connect'
 const key=gate.id?'avatars/v1/'+gate.id+'.webp':null
 try{
  deps=await open(gate);await deps.verify();ensure(now()<gate.expires)
  if(gate.mode==='cleanup'){
   phase='cleanup';const row=await deps.reclaim();ensure(row?.object===gate.id)
   await deps.storage.remove(key);ensure((await deps.mapping.lookup(gate.id)).phase==='deleted');passed=true
  }else{
   phase='folder authorization';ensure(await deps.storage.probe(stage=>{if(['token','root metadata','child metadata','root ACL','child ACL','quota'].includes(stage))phase=stage}))
   if(gate.mode==='check'){passed=true}
   else{
    phase='synthetic slot';const row=await deps.claim()
    ensure(row?.object===gate.id&&row.provider==='drive'&&row.phase==='unallocated'&&row.fileId===null)
    const image=await deps.encode();ensure(Buffer.isBuffer(image)&&image.length<=50000&&image.length>=20)
    ensure(now()<gate.expires);attempted=true;phase='synthetic upload'
    await deps.storage.put(key,image)
    const read=await deps.storage.read(key);ensure(Buffer.isBuffer(read)&&image.equals(read));passed=true
   }
  }
 }catch{log('Drive avatar proof: failed phase '+phase)}
 finally{
  if(attempted){try{await deps.storage.remove(key);ensure((await deps.mapping.lookup(gate.id)).phase==='deleted')}catch{clean=false;log('Drive avatar proof: exact synthetic slot needs cleanup')}}
  if(deps)try{await deps.close()}catch{clean=false;log('Drive avatar proof: connection close failed')}
 }
 if(passed&&clean)log('Drive avatar proof: PASS '+gate.mode+' (no user photos or account mutations)')
 return passed&&clean
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(!(await runDriveAvatarProof()))process.exitCode=1
}
