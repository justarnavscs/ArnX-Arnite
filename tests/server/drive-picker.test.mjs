import test from 'node:test'
import assert from 'node:assert/strict'
import {drivePickerConfig} from '../../server/drive-oauth-config.mjs'
import {createDriveRuntime} from '../../server/drive-oauth-runtime.mjs'
import {driveRoute} from '../../api/drive-oauth/[action].mjs'
import {validPickerConfig,exactFolderSelection,openPinnedFolderPicker,PICKER_SCOPE} from '../../src/admin/drive-picker.js'
import {requestDrive} from '../../src/admin/drive-connect-client.js'
import {makePrivateDriveAvatarStorage} from '../../server/avatars/drive-storage.mjs'
import {readFile} from 'node:fs/promises'
const rootId='synthetic-root-id',folderId='synthetic-child-id',appId='123456789012',developerKey='AIza'+'x'.repeat(35),clientId=appId+'-synthetic.apps.googleusercontent.com'
const env={ARNITE_DRIVE_PICKER_ENABLED:'true',ARNITE_DRIVE_PICKER_PROJECT_NUMBER:appId,ARNITE_DRIVE_PICKER_BROWSER_KEY:developerKey,ARNITE_DRIVE_AVATAR_ROOT_ID:rootId,ARNITE_DRIVE_AVATAR_FOLDER_ID:folderId}
const cfg=drivePickerConfig(env,clientId),mimeType='application/vnd.google-apps.folder'
const docs=[{id:rootId,mimeType},{id:folderId,mimeType}],origin='https://www.arnite.me'
test('Picker config is default off, same project/client and exact distinct pinned folder IDs',()=>{
 assert.equal(drivePickerConfig({},clientId),null)
 assert.ok(validPickerConfig(cfg));assert.equal(drivePickerConfig(env,'999999999999-other.apps.googleusercontent.com'),null)
 for(const patch of [{ARNITE_DRIVE_PICKER_ENABLED:'false'},{ARNITE_DRIVE_PICKER_BROWSER_KEY:'fake'},{ARNITE_DRIVE_AVATAR_FOLDER_ID:rootId},{ARNITE_DRIVE_PICKER_PROJECT_NUMBER:'abc'}])assert.equal(drivePickerConfig({...env,...patch},clientId),null)
 assert.equal(exactFolderSelection(cfg,docs),true)
 for(const bad of [[],[docs[0]],[docs[0],docs[0]],[docs[0],{...docs[1],id:'unrelated-folder'}],[docs[0],{...docs[1],mimeType:'image/webp'}]])assert.equal(exactFolderSelection(cfg,bad),false)
 assert.equal(driveRoute('POST','/api/drive-oauth/picker?action=picker'),'picker')
 assert.equal(driveRoute('POST','/api/drive-oauth/picker?action=start'),null)
 assert.equal(driveRoute('GET','/api/drive-oauth/picker'),null)
})
test('Picker requests only exact scoped in-memory token and exact pinned two folder selection',()=>{
 const seen={},results=[]
 class View{constructor(x){seen.view=x}setIncludeFolders(x){seen.folders=x;return this}setSelectFolderEnabled(x){seen.select=x;return this}setOwnedByMe(x){seen.owner=x;return this}setFileIds(x){seen.ids=x;return this}}
 class Builder{setAppId(x){seen.appId=x;return this}setDeveloperKey(x){seen.key=x;return this}setOrigin(x){seen.origin=x;return this}setOAuthToken(x){seen.hasToken=!!x;return this}setMaxItems(x){seen.max=x;return this}enableFeature(x){seen.multi=x;return this}addView(){return this}setCallback(f){seen.pick=f;return this}build(){return {setVisible(x){seen.visible=x},dispose(){seen.disposed=true}}}}
 const google={picker:{DocsView:View,ViewId:{FOLDERS:'folders'},PickerBuilder:Builder,Feature:{MULTISELECT_ENABLED:'multi'},Action:{PICKED:'picked',CANCEL:'cancel'}},accounts:{oauth2:{initTokenClient(c){seen.config=c;return {requestAccessToken(p){seen.prompt=p}}}}}}
 const stop=openPinnedFolderPicker({config:cfg,google,origin,onResult:x=>results.push(x)})
 assert.equal(seen.config.scope,PICKER_SCOPE);assert.equal(seen.config.include_granted_scopes,false);assert.equal(seen.prompt.prompt,'select_account')
 seen.config.callback({scope:PICKER_SCOPE,token_type:'Bearer',access_token:'t'.repeat(24),expires_in:3600})
 assert.equal(seen.ids,rootId+','+folderId);assert.equal(seen.max,2);assert.equal(seen.owner,true);assert.equal(seen.hasToken,true)
 seen.pick({action:'picked',docs});assert.deepEqual(results,['selected']);assert.equal(seen.disposed,true);stop()
 const bad=[];const end=openPinnedFolderPicker({config:cfg,google,origin,onResult:x=>bad.push(x)})
 seen.config.callback({scope:'https://www.googleapis.com/auth/drive',token_type:'Bearer',access_token:'t'.repeat(24),expires_in:3600})
 assert.deepEqual(bad,['unavailable']);end()
 const late=[];const stopLate=openPinnedFolderPicker({config:cfg,google,origin,onResult:x=>late.push(x)})
 stopLate();seen.config.callback({scope:PICKER_SCOPE,token_type:'Bearer',access_token:'t'.repeat(24),expires_in:3600});assert.deepEqual(late,[])
})
test('server Picker configuration requires fresh authoritative Owner session and saved custody; no token',async()=>{
 const owner='00000000-0000-4000-8000-000000000001',session='00000000-0000-4000-8000-000000000002',now=1798170000
 let stored='authorization-saved',proofAt=now
 const opts={clientId,stateKey:Buffer.alloc(32,1),vaultKey:Buffer.alloc(32,2),keyVersion:1,pickerConfig:cfg,clock:()=>now*1000,
  gateway:{status:async()=>stored},verifyStartOwner:async()=>({owner,session,proofAt}),exchange:()=>assert.fail(),verifyGoogle:()=>assert.fail(),revokeRefresh:()=>assert.fail()}
 const req={method:'POST',url:'/api/drive-oauth/picker',headers:{origin,'sec-fetch-site':'same-origin'}}
 const run=async(runtime,request=req)=>{const res={headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.body=JSON.parse(v)}};await runtime.picker(request,res);return res}
 let res=await run(createDriveRuntime(opts));assert.equal(res.statusCode,200);assert.deepEqual(res.body,{picker:cfg});assert.equal(res.headers['Cache-Control'],'private, no-store, max-age=0')
 assert.equal((await run(createDriveRuntime({...opts,pickerConfig:null}))).statusCode,403)
 assert.equal((await run(createDriveRuntime(opts),{...req,headers:{origin:'https://evil.invalid','sec-fetch-site':'cross-site'}})).statusCode,403)
 stored='pending';assert.equal((await run(createDriveRuntime(opts))).statusCode,403)
 stored='authorization-saved';proofAt=now-286;assert.equal((await run(createDriveRuntime(opts))).statusCode,403)
 const claims={sub:owner,session_id:session,role:'authenticated',aud:'authenticated',aal:'aal2',is_anonymous:false,exp:now+600,amr:[{method:'totp',timestamp:now}]}
 const auth={getSession:async()=>({data:{session:{user:{id:owner},access_token:'fixture.token'}}}),getClaims:async()=>({data:{claims}}),getUser:async()=>({data:{user:{id:owner}}})}
 const ret=await requestDrive(auth,owner,'picker',{now:()=>now,transport:async(url,init)=>{assert.equal(url,'/api/drive-oauth/picker');assert.equal(init.headers.Authorization,'Bearer fixture.token');return new Response(JSON.stringify({picker:cfg}))}})
 assert.deepEqual(ret,{picker:cfg,sessionId:session})
})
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
test('Picker document security header is isolated from normal Admin and all other private routes',async()=>{
 const cfg=JSON.parse(await readFile(new URL('../../vercel.json',import.meta.url),'utf8'))
 const picker=cfg.headers.find(x=>x.source==='/admin/drive-picker'),admin=cfg.headers.find(x=>x.source.includes('settings|install|signin'))
 assert.ok(picker.headers.some(x=>x.key==='Cross-Origin-Opener-Policy'&&x.value==='same-origin-allow-popups'))
 assert.ok(picker.headers.some(x=>x.key==='Cache-Control'&&x.value==='no-store'))
 assert.ok(admin.headers.every(x=>!x.value.includes('accounts.google.com/gsi/client')))
 assert.ok(cfg.rewrites.some(x=>x.source==='/admin/drive-picker'&&x.destination==='/auth.html'))
})
