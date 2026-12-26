import test from 'node:test'
import assert from 'node:assert/strict'
import {makePrivateDriveAvatarStorage} from '../../server/avatars/drive-storage.mjs'
const rootId='synthetic-root-id',folderId='synthetic-child-id',mimeType='application/vnd.google-apps.folder'
test('probe stage is bounded and distinguishes token, root, child, private ACL, and quota failures without listing content',async()=>{
 const stages=[],hits=[];const owner='arnitestorage@gmail.com'
 const meta=id=>({id,name:id===rootId?'arnite.me':'Profile Photos',mimeType,trashed:false,ownedByMe:true,isAppAuthorized:true,owners:[{emailAddress:owner,me:true}],parents:id===folderId?[rootId]:[]})
 let fail=''
 const transport=async(url,init)=>{
  const u=new URL(url),path=u.pathname;hits.push(path);assert.equal(init.method,'GET')
  const acl=path.endsWith('/permissions'),id=path.split('/')[4]
  const stage=path.endsWith('/about')?'quota':acl?(id===rootId?'root ACL':'child ACL'):(id===rootId?'root metadata':'child metadata')
  let body=stage==='quota'?{user:{emailAddress:owner,me:true},storageQuota:{limit:'15000000000',usage:'0'}}:acl?{permissions:[{type:'user',role:'owner',emailAddress:owner}]}:meta(id)
  return {ok:stage!==fail,url,body:new Response(JSON.stringify(body)).body}
 }
 const storage=makePrivateDriveAvatarStorage({rootId,folderId,getAccessToken:async()=>{if(fail==='token')throw Error('secret');return 't'.repeat(24)},mapping:{},transport})
 assert.equal(await storage.probe(x=>stages.push(x)),true);assert.deepEqual(stages,['token','root metadata','child metadata','root ACL','child ACL','quota']);assert.equal(hits.length,5)
 for(const bad of stages.slice()){fail=bad;const seen=[];await assert.rejects(storage.probe(x=>seen.push(x)));assert.equal(seen.at(-1),bad)}
})
