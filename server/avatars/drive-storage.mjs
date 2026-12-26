// Private Drive avatar storage candidate. No live credential or provider traffic in fixtures.
import {createHash,randomBytes} from 'node:crypto'
import {MAX_OUTPUT} from './handler.mjs'
import {validateWebpOutput} from './raster.mjs'
const API='https://www.googleapis.com',OWNER='arnitestorage@gmail.com'
const FOLDER='application/vnd.google-apps.folder',ID=/^[A-Za-z0-9_-]{10,200}$/u
const KEY=/^avatars\/v1\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.webp$/u
const HASH=/^[a-f0-9]{64}$/u
export const PHOTO_QUOTA_BYTES=13_000_000_000
const SAFETY_RESERVE=1_000_000_000n
const fields='id,name,mimeType,parents,trashed,ownedByMe,owners(emailAddress,me),driveId,isAppAuthorized,size,sha256Checksum,appProperties'
const deny=()=>{throw Error('Private photo storage unavailable')}
function objectId(key){const m=typeof key==='string'&&key.match(KEY);if(!m)deny();return m[1]}
function sha(image){return createHash('sha256').update(image).digest('hex')}
function validImage(bytes){return Buffer.isBuffer(bytes)&&bytes.length>=20&&bytes.length<=MAX_OUTPUT&&validateWebpOutput(bytes)}
async function bytes(response,max,expected){
 if(!response.body)deny()
 const reader=response.body.getReader(),chunks=[];let count=0
 try{
  for(;;){const next=await reader.read();if(next.done)break
   if(!(next.value instanceof Uint8Array))deny()
   count+=next.value.byteLength;if(count>max||(expected!==undefined&&count>expected))deny()
   chunks.push(Buffer.from(next.value))
  }
  if(expected!==undefined&&count!==expected)deny()
  return Buffer.concat(chunks,count)
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
async function json(response,max=65536){
 if(!response.ok){await response.body?.cancel().catch(()=>{});deny()}
 const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(response,max)))
 if(!value||typeof value!=='object'||Array.isArray(value))deny()
 return value
}
function id(value){if(typeof value!=='string'||!ID.test(value))deny();return value}
function accountOwns(meta,expectedId){
 return meta?.id===expectedId&&meta.trashed===false&&meta.ownedByMe===true&&meta.isAppAuthorized===true&&!meta.driveId&&
 Array.isArray(meta.owners)&&meta.owners.length===1&&meta.owners[0].emailAddress===OWNER&&meta.owners[0].me===true
}
function exactParent(meta,parent){return Array.isArray(meta.parents)&&meta.parents.length===1&&meta.parents[0]===parent}
function fileName(object){return 'arnite-avatar-'+object+'.webp'}
function mappingRow(row,object,folder){
 if(row?.provider!=='drive'||!ID.test(row.fileId??'')||row.parentId!==folder||row.object!==object||
    !Number.isSafeInteger(row.bytes)||row.bytes<20||row.bytes>MAX_OUTPUT||!HASH.test(row.hash??'')||
    !['allocated','started','stored','deleted'].includes(row.phase))deny()
 return row
}
function asCount(v){if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,19})$/.test(v))deny();return BigInt(v)}
export function makePrivateDriveAvatarStorage({rootId,folderId,getAccessToken,mapping,transport=globalThis.fetch,legacyRead,legacyRemove}){
 id(rootId);id(folderId)
 if(rootId===folderId||typeof getAccessToken!=='function'||typeof transport!=='function'||!mapping)deny()
 async function context(signal){
  const deadline=AbortSignal.timeout(20000)
  const token=await getAccessToken()
  if(deadline.aborted||signal?.aborted)deny()
  if(typeof token!=='string'||!/^[-A-Za-z0-9._~+/=]{20,4096}$/u.test(token))deny()
  return async function request(path,{method='GET',headers={},body}={}){
   const url=new URL(path,API)
   if(url.origin!==API||!/^\/(?:drive\/v3\/|upload\/drive\/v3\/)/.test(url.pathname))deny()
   const timeout=AbortSignal.timeout(5000)
   const res=await transport(url.href,{method,headers:{...headers,Authorization:'Bearer '+token},body,
    redirect:'error',credentials:'omit',cache:'no-store',signal:signal?AbortSignal.any([signal,deadline,timeout]):AbortSignal.any([deadline,timeout])})
   if(!res||res.redirected||res.url!==url.href)deny()
   return res
  }
 }
 const metadata=(req,fileId)=>req('/drive/v3/files/'+id(fileId)+'?fields='+encodeURIComponent(fields)).then(r=>json(r))
 async function privateAcl(req,fileId){
  const value=await json(await req('/drive/v3/files/'+id(fileId)+'/permissions?pageSize=100&fields='+encodeURIComponent('nextPageToken,permissions(type,role,emailAddress,deleted)')))
  if(value.nextPageToken||!Array.isArray(value.permissions)||value.permissions.length!==1||
     value.permissions[0].type!=='user'||value.permissions[0].role!=='owner'||value.permissions[0].emailAddress!==OWNER||value.permissions[0].deleted===true)deny()
 }
 async function folders(req,privacy=true,stage=()=>{}){
  stage('root metadata')
  const root=await metadata(req,rootId)
  if(!accountOwns(root,rootId)||root.name!=='arnite.me'||root.mimeType!==FOLDER)deny()
  stage('child metadata')
  const folder=await metadata(req,folderId)
  if(!accountOwns(folder,folderId)||folder.name!=='Profile Photos'||folder.mimeType!==FOLDER||!exactParent(folder,rootId))deny()
  if(privacy){stage('root ACL');await privateAcl(req,rootId);stage('child ACL');await privateAcl(req,folderId)}
 }
 async function capacity(req,image){
  const about=await json(await req('/drive/v3/about?fields='+encodeURIComponent('user(emailAddress,me),storageQuota(limit,usage)')))
  if(about.user?.emailAddress!==OWNER||about.user.me!==true)deny()
  const limit=asCount(about.storageQuota?.limit),usage=asCount(about.storageQuota?.usage)
  // Independent 13 GB photo reservation + independent 1 GB log cap leave 1 GB safety on a 15 GB account.
  // The physical remaining-space check protects that 1 GB without double-counting already-used log bytes.
  // Do not lock reads/removals on storage capacity or log usage.
  if(limit-usage<SAFETY_RESERVE+BigInt(image.length))deny()
 }
 async function verifyMetadata(req,row,object,acl=true){
  const m=await metadata(req,row.fileId)
  if(!accountOwns(m,row.fileId)||!exactParent(m,folderId)||m.name!==fileName(object)||m.mimeType!=='image/webp'||
     m.size!==String(row.bytes)||m.appProperties?.arnite_avatar!==object||m.appProperties?.arnite_version!=='1'||
     (m.sha256Checksum!==undefined&&m.sha256Checksum!==row.hash))deny()
  if(acl)await privateAcl(req,row.fileId)
 }
 async function readback(req,row,object){
  await verifyMetadata(req,row,object)
  const res=await req('/drive/v3/files/'+id(row.fileId)+'?alt=media')
  if(!res.ok||res.headers.get('content-type')?.split(';')[0]!=='image/webp'){await res.body?.cancel().catch(()=>{});deny()}
  const media=await bytes(res,MAX_OUTPUT,row.bytes)
  if(!validImage(media)||sha(media)!==row.hash)deny()
  return media
 }
 return {
  // Read-only readiness; never lists files, downloads content, or creates a grant.
  async probe(stage=()=>{}){stage('token');const req=await context();await folders(req,true,stage);stage('quota');await capacity(req,{length:MAX_OUTPUT});return true},
  async put(key,image){
   const object=objectId(key)
   if(!validImage(image))deny()
   let existing=await mapping.lookup(object,'put')
   if(existing?.provider!=='drive'||existing.object!==object)deny() // Never write or create Blob fallback.
   const req=await context()
   await folders(req)
   await capacity(req,image)
   const hash=sha(image)
   if(existing.fileId==null){
    const generated=await json(await req('/drive/v3/files/generateIds?count=1&space=drive&type=files'))
    if(generated.space!=='drive'||!Array.isArray(generated.ids)||generated.ids.length!==1)deny()
    // Transaction persists generated ID and exact bytes/hash before any external write.
    existing=await mapping.reserve({object,fileId:id(generated.ids[0]),parentId:folderId,bytes:image.length,hash,quota:PHOTO_QUOTA_BYTES})
   }
   const row=mappingRow(existing,object,folderId)
   if(row.bytes!==image.length||row.hash!==hash||row.phase==='deleted')deny()
   if(row.phase==='stored'){await readback(req,row,object);return}
   await mapping.markStarted(row)
   const meta={id:row.fileId,name:fileName(object),mimeType:'image/webp',parents:[folderId],appProperties:{arnite_avatar:object,arnite_version:'1'}}
   const boundary='arnite_'+randomBytes(24).toString('hex')
   const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(meta)+'\r\n--'+boundary+'\r\nContent-Type: image/webp\r\n\r\n'),image,Buffer.from('\r\n--'+boundary+'--\r\n')])
   const res=await req('/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})
   if(res.status===409){await res.body?.cancel().catch(()=>{})}
   else if((await json(res)).id!==row.fileId)deny()
   // Retried generated IDs do not overwrite. Verify exact metadata, ACL and media before ledger finish.
   await readback(req,row,object);await folders(req);await mapping.confirmStored(row)
  },
  async read(key){
   const object=objectId(key),row=await mapping.lookup(object,'read')
   // Legacy read is safe only with explicit prior provider attribution and pinned private Blob.
   if(row?.provider==='blob'&&row.object===object)return typeof legacyRead==='function'?legacyRead(key):null
   const m=mappingRow(row,object,folderId);if(m.phase!=='stored')deny()
   const req=await context();await folders(req)
   return readback(req,m,object)
  },
  async remove(key,signal){
   const object=objectId(key),row=await mapping.lookup(object,'remove')
   if(row?.provider==='blob'&&row.object===object){if(typeof legacyRemove!=='function')deny();return legacyRemove(key,signal)}
   if(row?.provider!=='drive'||row.object!==object)deny()
   if(row.fileId==null||row.phase==='allocated'){await mapping.confirmNeverWritten({object});return}
   const m=mappingRow(row,object,folderId)
   if(m.phase==='deleted')return
   const req=await context(signal);await folders(req,false)
   // 404 is ambiguous (access lost or missing). Never acknowledge ambiguous deletion.
   // Exact ownership/path/marker proof is required before the only destructive call.
   await verifyMetadata(req,m,object,false)
   const res=await req('/drive/v3/files/'+id(m.fileId),{method:'DELETE'})
   if(res.status!==204){await res.body?.cancel().catch(()=>{});deny()}
   await mapping.confirmDeleted(m)
  }
 }
}
