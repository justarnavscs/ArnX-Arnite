import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,createCipheriv} from 'node:crypto'
import sharp from 'sharp'
import {avatarHandler,avatarObjectKey} from '../../server/avatars/handler.mjs'
import {encodeProfilePhoto} from '../../docs/rollouts/arnite-avatar-provider.mjs'
import {makePrivateDriveAvatarStorage,PHOTO_QUOTA_BYTES} from '../../server/avatars/drive-storage.mjs'
import {makeDriveAvatarToken} from '../../server/avatars/drive-token.mjs'
const root='synthetic-root-id',folder='synthetic-photos-id',file='synthetic-generated-file-id'
const object='00000000-0000-4000-8000-000000000001',key=avatarObjectKey(object)
const owner='arnitestorage@gmail.com',actor='00000000-0000-4000-8000-000000000002',session='00000000-0000-4000-8000-000000000003'
const token='synthetic-access-token-for-fixture'
const sha=b=>createHash('sha256').update(b).digest('hex')
const own=(id,name,mimeType,parents)=>({id,name,mimeType,parents,trashed:false,ownedByMe:true,isAppAuthorized:true,owners:[{emailAddress:owner,me:true}]})
function fixture(){
 let row={object,provider:'drive'},meta=null,media=null,loseResponse=false,shared=false,wrongParent=false,lowQuota=false,deleteStatus=204,legacyRead=0,legacyRemove=0,uploadAttempts=0,tokenCalls=0
 const paths=[]
 const reply=(url,value,status=200,headers={})=>{
  const r=new Response(status===204?null:Buffer.isBuffer(value)?value:JSON.stringify(value),{status,headers})
  Object.defineProperty(r,'url',{value:url});return r
 }
 const transport=async(url,opt)=>{
  const u=new URL(url);assert.equal(u.origin,'https://www.googleapis.com');assert.equal(opt.redirect,'error');assert.equal(opt.headers.Authorization,'Bearer '+token);paths.push(opt.method+' '+u.pathname)
  if(u.pathname==='/drive/v3/about')return reply(url,{user:{emailAddress:owner,me:true},storageQuota:{limit:'15000000000',usage:lowQuota?'14500000000':'50000'}})
  if(u.pathname==='/drive/v3/files/generateIds')return reply(url,{space:'drive',ids:[file]})
  if(u.pathname.endsWith('/permissions'))return reply(url,{permissions:shared?[{type:'anyone',role:'reader'}]:[{type:'user',role:'owner',emailAddress:owner}]})
  if(u.pathname==='/drive/v3/files/'+root)return reply(url,own(root,'arnite.me','application/vnd.google-apps.folder',['synthetic-my-drive']))
  if(u.pathname==='/drive/v3/files/'+folder)return reply(url,own(folder,'Profile Photos','application/vnd.google-apps.folder',[wrongParent?'other-parent':root]))
  if(u.pathname==='/upload/drive/v3/files'){
   uploadAttempts++;assert.equal(row.fileId,file);assert.equal(row.phase,'started') // durable pre-write
   if(meta)return reply(url,{},409)
   const text=opt.body.toString('latin1'),first=text.indexOf('\r\n\r\n')+4,second=text.indexOf('\r\n--',first)
   const m=JSON.parse(opt.body.subarray(first,second).toString('utf8'))
   assert.deepEqual(m.parents,[folder]);assert.equal(m.id,file);assert.equal(m.name,'arnite-avatar-'+object+'.webp')
   const mediaOffset=text.indexOf('\r\n\r\n',second)+4,mediaEnd=text.lastIndexOf('\r\n--')
   media=opt.body.subarray(mediaOffset,mediaEnd)
   meta={...own(file,m.name,'image/webp',[folder]),size:String(media.length),appProperties:m.appProperties,sha256Checksum:sha(media)}
   if(loseResponse)throw Error('simulated lost response')
   return reply(url,{id:file})
  }
  if(u.pathname==='/drive/v3/files/'+file){
   if(opt.method==='DELETE'){if(deleteStatus===204){meta=null;media=null}return reply(url,{},deleteStatus)}
   if(!meta)return reply(url,{},404)
   return u.searchParams.get('alt')==='media'?reply(url,media,200,{'Content-Type':'image/webp'}):reply(url,meta)
  }
  assert.fail('unexpected transport '+u.pathname)
 }
 const mapping={
  lookup:async()=>({...row}),
  reserve:async x=>{assert.equal(x.quota,PHOTO_QUOTA_BYTES);assert.equal(x.parentId,folder);row={...row,...x,phase:'allocated'};return row},
  markStarted:async()=>{row.phase='started'},
  confirmStored:async()=>{row.phase='stored'},
  confirmDeleted:async()=>{row.phase='deleted'},
  confirmNeverWritten:async()=>{row.phase='deleted'}
 }
 const storage=makePrivateDriveAvatarStorage({rootId:root,folderId:folder,mapping,transport,getAccessToken:async()=>{tokenCalls++;return token},
  legacyRead:async()=>{legacyRead++;return null},legacyRemove:async()=>{legacyRemove++}})
 return {storage,paths,setLost:x=>{loseResponse=x},setShared:x=>{shared=x},setWrongParent:x=>{wrongParent=x},setLowQuota:x=>{lowQuota=x},setDeleteStatus:x=>{deleteStatus=x},
  setLegacy:()=>{row={object,provider:'blob'}},getRow:()=>row,getUploads:()=>uploadAttempts,getTokenCalls:()=>tokenCalls,getLegacy:()=>({legacyRead,legacyRemove})}
}
const png=()=>sharp({create:{width:64,height:64,channels:3,background:'#775522'}}).png().toBuffer()
test('Drive transport preserves immutable preallocated ID after lost response, confirms bytes and scoped deletion',async()=>{
 const f=fixture(),image=await encodeProfilePhoto(await png(),'png')
 f.setLost(true);await assert.rejects(f.storage.put(key,image));assert.equal(f.getRow().phase,'started')
 f.setLost(false);await f.storage.put(key,image);assert.equal(f.getRow().phase,'stored');assert.equal(f.getUploads(),2)
 assert.deepEqual(await f.storage.read(key),image)
 f.setDeleteStatus(404);await assert.rejects(f.storage.remove(key));assert.equal(f.getRow().phase,'stored')
 f.setDeleteStatus(204);await f.storage.remove(key);assert.equal(f.getRow().phase,'deleted')
 await f.storage.remove(key);assert.equal(f.paths.filter(p=>p.startsWith('DELETE')).length,2)
})
test('folder, sharing and quota fail closed before write; legacy Blob only reads/removes',async()=>{
 const image=await encodeProfilePhoto(await png(),'png')
 for(const action of ['shared','wrong-parent','quota']){
  const f=fixture();if(action==='shared')f.setShared(true);if(action==='wrong-parent')f.setWrongParent(true);if(action==='quota')f.setLowQuota(true)
  await assert.rejects(f.storage.put(key,image));assert.equal(f.getUploads(),0)
 }
 const legacy=fixture();legacy.setLegacy()
 await assert.rejects(legacy.storage.put(key,image));assert.equal(legacy.getTokenCalls(),0)
 await legacy.storage.read(key);await legacy.storage.remove(key)
 assert.deepEqual(legacy.getLegacy(),{legacyRead:1,legacyRemove:1});assert.equal(legacy.getTokenCalls(),0)
 const f=fixture();await f.storage.put(key,image);f.setLowQuota(true)
 assert.deepEqual(await f.storage.read(key),image);await f.storage.remove(key)
})
test('existing account avatar entry point retains validation and authoritative post-delivery check',async()=>{
 const f=fixture(),source=await png();let current=null,readChecks=0,identities=0
 const handler=avatarHandler({origin:'https://www.arnite.me',identity:async()=>{identities++;return {actor,session}},
  operation:async(_principal,action)=>{if(action==='start')return {object};if(action==='finish'){current=object;return {previous:null}};if(action==='read_check')readChecks++;return {object:current}},
  encode:encodeProfilePhoto,put:f.storage.put,read:f.storage.read,cleanup:async()=>{}})
 const call=async(body,headers={})=>{
  const req={method:'POST',headers:{origin:'https://www.arnite.me','content-type':'application/json','sec-fetch-site':'same-origin',authorization:'Bearer synthetic-token',...headers},body}
  const res={setHeader(){},status(c){this.code=c;return this},json(x){this.body=x;return this}}
  await handler(req,res);return res
 }
 const bad=await call({action:'replace',image:'c3Zn',extension:'png',mime:'image/png'},{origin:'https://evil.invalid'})
 assert.equal(bad.code,403);assert.equal(identities,0)
 const good=await call({action:'replace',image:source.toString('base64'),extension:'png',mime:'image/png'})
 assert.equal(good.code,200);assert.equal(f.getRow().phase,'stored')
 const read=await call({action:'read'});assert.equal(read.code,200);assert.equal(read.body.image,good.body.image);assert.equal(readChecks,2)
})
test('only pinned encrypted custody can refresh Drive token; no extra or rotated scope accepted',async()=>{
 const key=Buffer.alloc(32,5),version=1,subject='1234567890123456',refresh='synthetic-refresh-token'
 const iv=Buffer.alloc(12,1),cipher=createCipheriv('aes-256-gcm',key,iv)
 cipher.setAAD(Buffer.from(JSON.stringify(['drive-vault-v1',actor,subject,version])))
 const body=Buffer.concat([cipher.update(JSON.stringify({refreshToken:refresh})),cipher.final()])
 const ciphertext=[iv,cipher.getAuthTag(),body].map(x=>x.toString('base64url')).join('.')
 let vault={owner:actor,subject,keyVersion:version,ciphertext},calls=0,scope='openid email https://www.googleapis.com/auth/drive.file'
 const obtain=makeDriveAvatarToken({readVault:async()=>vault,key,keyVersion:version,expectedOwner:actor,expectedSubject:subject,
  clientId:'synthetic.apps.googleusercontent.com',clientSecret:'synthetic-client-secret',transport:async(url,opt)=>{
   calls++;assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(opt.redirect,'error')
   assert.equal(opt.body.get('refresh_token'),refresh)
   const r=new Response(JSON.stringify({token_type:'Bearer',access_token:token,expires_in:3600,scope}));Object.defineProperty(r,'url',{value:url});return r
  }})
 assert.equal(await obtain(),token);assert.equal(calls,1)
 scope='https://www.googleapis.com/auth/drive';await assert.rejects(obtain());assert.equal(calls,2)
 vault={...vault,subject:'999'};await assert.rejects(obtain());assert.equal(calls,2)
})

test('folder readiness is read-only and rejects missing private grants or quota before bytes',async()=>{
 const f=fixture();assert.equal(await f.storage.probe(),true);assert.equal(f.getUploads(),0);assert.ok(f.paths.every(p=>p.startsWith('GET ')))
 for(const change of [x=>x.setShared(true),x=>x.setWrongParent(true),x=>x.setLowQuota(true)]){const q=fixture();change(q);await assert.rejects(q.storage.probe());assert.equal(q.getUploads(),0);assert.ok(q.paths.every(p=>p.startsWith('GET ')))}
})
