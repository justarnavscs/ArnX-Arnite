// Only constant parameterized statements accepted by the Drive worker driver.
export const DRIVE_OPERATION_SQL='select arnite_private.avatar_drive_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj'
const ORIG_OPERATION_SQL='select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj'
const REFERENCE_SQL='select arnite_private.avatar_drive_ref($1::uuid,$2::text) as obj'
const RESERVE_SQL='select arnite_private.avatar_drive_reserve($1::uuid,$2::text,$3::text,$4::integer,$5::text) as obj'
const TRANSITION_SQL='select arnite_private.avatar_drive_transition($1::uuid,$2::text,$3::text)'
const VAULT_SQL='select owner_id,subject,key_version,refresh_ciphertext from arnite_private.avatar_drive_vault_read($1::text,$2::text)'
export const driveAvatarQueries=new Set([DRIVE_OPERATION_SQL,REFERENCE_SQL,RESERVE_SQL,TRANSITION_SQL,VAULT_SQL,
 'select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj'])
const deny=()=>{throw Error('Private photo storage unavailable')}
export function makeDriveAvatarGateway(query,{rootId,folderId}){
 const one=async(sql,params)=>{const result=await query(sql,params);if(!Array.isArray(result?.rows)||result.rows.length!==1)deny();return result.rows[0]}
 const obj=async(sql,params)=>{const result=await one(sql,params);if(!result.obj||typeof result.obj!=='object')deny();return result.obj}
 const transition=async(object,fileId,verb)=>{await one(TRANSITION_SQL,[object,fileId,verb])}
 return {
  ledgerQuery:(sql,params,signal)=>query(sql===ORIG_OPERATION_SQL?DRIVE_OPERATION_SQL:sql,params,signal),
  mapping:{
   lookup:(object,action)=>obj(REFERENCE_SQL,[object,action]),
   reserve:({object,fileId,parentId,bytes,hash})=>{if(parentId!==folderId)deny();return obj(RESERVE_SQL,[object,fileId,parentId,bytes,hash])},
   markStarted:row=>transition(row.object,row.fileId,'started'),
   confirmStored:row=>transition(row.object,row.fileId,'stored'),
   confirmDeleted:row=>transition(row.object,row.fileId,'deleted'),
   confirmNeverWritten:({object})=>transition(object,null,'never'),
  },
  readVault:async()=>{const r=await one(VAULT_SQL,[rootId,folderId]);return {owner:r.owner_id,subject:r.subject,keyVersion:r.key_version,ciphertext:r.refresh_ciphertext}}
 }
}
