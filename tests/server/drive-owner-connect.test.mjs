import test from 'node:test'
import assert from 'node:assert/strict'
import statusHandler, {driveRoute} from '../../api/drive-oauth/[action].mjs'
import {createDriveRuntime} from '../../server/drive-oauth-runtime.mjs'
import {freshDriveClaims,requestDrive,verifiedGoogleLocation,driveCallbackHint} from '../../src/admin/drive-connect-client.js'
const owner='00000000-0000-4000-8000-000000000001',session='00000000-0000-4000-8000-000000000002'
const now=1798170000,origin='https://www.arnite.me',clientId='synthetic.apps.googleusercontent.com'
const claims={sub:owner,session_id:session,role:'authenticated',aud:'authenticated',aal:'aal2',is_anonymous:false,exp:now+600,amr:[{method:'totp',timestamp:now}]}
const location=()=>{
 const u=new URL('https://accounts.google.com/o/oauth2/v2/auth')
 u.search=new URLSearchParams({client_id:clientId,redirect_uri:origin+'/api/drive-oauth/callback',response_type:'code',scope:'openid email https://www.googleapis.com/auth/drive.file',state:'A'.repeat(43),nonce:'B'.repeat(43),code_challenge:'C'.repeat(43),code_challenge_method:'S256',access_type:'offline',prompt:'consent',include_granted_scopes:'false',login_hint:'fixture@gmail.com'})
 return u.href
}
test('allow exact Google consent location only; callback hash is a hint, not a status',()=>{
 const valid=location();assert.equal(verifiedGoogleLocation(valid),valid)
 for(const bad of [
   valid.replace('accounts.google.com','accounts.google.com.attacker.invalid'),
   valid.replace('https:','http:'),valid.replace('/o/oauth2/v2/auth','/other'),
   valid.replace('accounts.google.com','fake@accounts.google.com'),valid+'&state=duplicate',valid+'#x',
   valid.replace('response_type=code','response_type=token'),
   valid.replace('arnite.me%2Fapi','attacker.invalid%2Fapi'),valid.replace('S256','plain'),
   valid.replace('drive.file','drive'),valid+'&unknown=1',valid.replace('fixture%40gmail.com','other%40evil.invalid'),
 ]) assert.equal(verifiedGoogleLocation(bad),null)
 assert.equal(driveCallbackHint('#drive-connected'),true);assert.equal(driveCallbackHint('#drive-unavailable'),true)
 assert.equal(driveCallbackHint('#connected'),false)
})
test('client sends only exact verified bearer to fixed same-origin route and refuses stale or swapped sessions',async()=>{
 let current={user:{id:owner},access_token:'synthetic.bearer'},p=claims,calls=0
 const auth={getSession:async()=>({data:{session:current}}),getClaims:async(token)=>{assert.equal(token,current.access_token);return {data:{claims:p}}},getUser:async()=>({data:{user:{id:owner}}})}
 const fresh=()=>now
 assert.equal(freshDriveClaims(claims,owner,session,now),true)
 const request=(verb,value,opts={})=>requestDrive(auth,owner,verb,{sessionId:session,now:fresh,...opts,transport:async(path,init)=>{
  calls++;assert.equal(path,'/api/drive-oauth/'+verb);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.equal(init.credentials,'same-origin');assert.equal(init.headers.Authorization,'Bearer synthetic.bearer')
  return new Response(JSON.stringify(value))
 }})
 assert.deepEqual(await request('status',{status:'pending'}),{status:'pending',sessionId:session})
 assert.deepEqual(await request('start',{authorize:location()}),{location:location()})
 await assert.rejects(request('status',{connected:true}));await assert.rejects(request('start',{authorize:'https://evil.invalid'}))
 const before=calls
 p={...claims,amr:[{method:'totp',timestamp:now-286}]};await assert.rejects(request('start',{authorize:location()}),e=>e.code==='verify')
 p={...claims,session_id:owner};await assert.rejects(request('start',{authorize:location()}),e=>e.code==='verify')
 assert.equal(calls,before)
 p=claims
 const swap=requestDrive(auth,owner,'start',{sessionId:session,now:fresh,transport:async()=>{current={...current,access_token:'switched.token'};return new Response(JSON.stringify({authorize:location()}))}})
 await assert.rejects(swap,e=>e.code==='session')
})
test('status endpoint default-off, then runtime returns only exact fresh owner authoritative result',async()=>{
 const res=()=>({headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.body=v}})
 const off=res();await statusHandler(new Proxy({},{get(){throw Error('disabled request read')}}),off);assert.equal(off.statusCode,404);assert.equal(off.headers['Referrer-Policy'],'no-referrer')
 let stored='pending',calls=0,proof=now
 const runtime=createDriveRuntime({clientId,stateKey:Buffer.alloc(32,1),vaultKey:Buffer.alloc(32,2),keyVersion:1,clock:()=>now*1000,
  gateway:{status:async p=>{calls++;assert.equal(p.owner,owner);return stored}},
  verifyStartOwner:async()=>({owner,session,proofAt:proof}),exchange:()=>assert.fail(),verifyGoogle:()=>assert.fail(),revokeRefresh:()=>assert.fail()})
 const req={method:'POST',url:'/api/drive-oauth/status',headers:{origin,'sec-fetch-site':'same-origin'}}
 const result=res();await runtime.status(req,result);assert.equal(result.statusCode,200);assert.deepEqual(JSON.parse(result.body),{status:'pending'})
 stored='authorization-saved';const saved=res();await runtime.status(req,saved);assert.deepEqual(JSON.parse(saved.body),{status:'authorization-saved'})
 stored={connected:true};const unsafe=res();await runtime.status(req,unsafe);assert.equal(unsafe.statusCode,403)
 proof=now-301;const stale=res();await runtime.status(req,stale);assert.equal(stale.statusCode,403)
 const bad=res();await runtime.status({...req,headers:{origin:'https://evil.invalid','sec-fetch-site':'cross-site'}},bad);assert.equal(bad.statusCode,403)
 assert.equal(calls,3)
})

test('single Hobby function dispatches exact paths and matching platform action only',()=>{
 assert.equal(driveRoute('POST','/api/drive-oauth/start'),'start');assert.equal(driveRoute('POST','/api/drive-oauth/status'),'status');assert.equal(driveRoute('POST','/api/drive-oauth/status?action=status'),'status');assert.equal(driveRoute('POST','/api/drive-oauth/start?action=start'),'start');assert.equal(driveRoute('GET','/api/drive-oauth/callback?code=fake&state=fake'),'callback')
 for(const [method,url] of [['GET','/api/drive-oauth/status'],['GET','/api/drive-oauth/start'],['POST','/api/drive-oauth/callback?code=fake'],['POST','/api/drive-oauth/start?action=status'],['POST','/api/drive-oauth/status?action=status&action=status'],['POST','/api/drive-oauth/status?action=status&extra=1'],['POST','/api/drive-oauth/status?other=1'],['POST','/api/drive-oauth/unknown'],['POST','/api/drive-oauth/start/'],['GET','/api/drive-oauth/%63allback?code=fake'],['GET','https://www.arnite.me/api/drive-oauth/callback?code=fake'],['GET','/api/drive-oauth/callback'],['GET','/api/drive-oauth/callback?'+ 'a'.repeat(8192)]])assert.equal(driveRoute(method,url),null)
})
