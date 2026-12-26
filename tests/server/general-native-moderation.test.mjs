import test from 'node:test'
import assert from 'node:assert/strict'
import {generalAccountControlsHandler,generalBackend} from '../../api/general-account-controls.mjs'
import {edgeNetworkKey,createGeneralIngressAdmission,generalIngressConfigured} from '../../server/general-ingress-rate.mjs'
const owner='10000000-0000-4000-8000-000000000001',member='10000000-0000-4000-8000-000000000002',elevated='10000000-0000-4000-8000-000000000003',sid='10000000-0000-4000-8000-000000000004',rid='10000000-0000-4000-8000-000000000005'
const origin='https://www.arnite.me',scope='native-provider-and-existing-session-revocation'
function fixture(){
 let actor=owner,aal='aal2',pending=false,providerFail=false,readbackFail=false,until=null,action,providerCalls=0,finishes=0
 const backend={auth:{getUser:async()=>({data:{user:{id:actor}}}),getClaims:async()=>({data:{claims:{sub:actor,role:'authenticated',session_id:sid,aal,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}]}}}),admin:{
 updateUserById:async(id,{ban_duration})=>{providerCalls++;if(providerFail)return {error:{code:'fixture_failure'}};until=ban_duration==='none'?null:new Date(Date.now()+Number(ban_duration.slice(0,-1))*3600000).toISOString();return {data:{user:{id,banned_until:until}}}},
 getUserById:async(id)=>({data:{user:{id,banned_until:readbackFail?null:until}}})
 }},rpc:async(name,args)=>{
 if(name.endsWith('_status'))return actor!==owner?{error:{code:'42501'}}:{data:{enabled:true,scope,allowed_ids:args.targets.includes(member)?[member]:[],restrictions:pending?[{id:member,status:'unconfirmed'}]:[]}}
 if(name.endsWith('_begin')){if(pending)return {error:{code:'PT409'}};pending=true;action=args.action;return {data:action==='cleared'?'pending_clear':'pending_restrict'}}
 if(name.endsWith('_finish')){finishes++;pending=false;return {data:action}}
 throw Error('Unexpected RPC')
 }}
 return {backend,actor:(id,a='aal2')=>{actor=id;aal=a},providerFail:()=>{providerFail=true},readbackFail:()=>{readbackFail=true},calls:()=>({providerCalls,finishes})}
}
async function call(h,body,headers={}){let status,data,responseHeaders={};await h({method:'POST',body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer fixture.token.value',...headers}},{setHeader(k,v){responseHeaders[k]=v},status(n){status=n;return this},json(v){data=v}});return {status,data,responseHeaders}}
test('default-off and exact owner ordinary-target native provider scope',async()=>{
 const f=fixture(),h=generalAccountControlsHandler({backend:f.backend,origin}),action={target:member,action:'suspended',hours:3,requestId:rid}
 assert.equal(generalBackend({}),null)
 assert.equal((await call(generalAccountControlsHandler(),action)).status,503)
 assert.equal((await call(h,action,{origin:'https://other.invalid'})).status,403)
 assert.equal((await call(h,{...action,target:elevated})).status,403)
 f.actor(member);assert.equal((await call(h,action)).status,403)
 f.actor(owner,'aal1');assert.equal((await call(h,action)).status,428)
 f.actor(owner);assert.equal((await call(h,{...action,hours:721})).status,400)
 assert.deepEqual(f.calls(),{providerCalls:0,finishes:0})
 const r=await call(h,action);assert.equal(r.status,200);assert.equal(r.data.scope,scope)
 f.providerFail();const failure=await call(h,action);assert.equal(failure.status,503);assert.equal(failure.data.confirmed,false)
 assert.equal((await call(h,{targets:[member]})).data.restrictions[0].status,'unconfirmed')
 assert.deepEqual(f.calls(),{providerCalls:2,finishes:1})
 assert.equal((await call(h,action)).status,409)
})
test('fresh native readback mismatch never returns completion',async()=>{
 const f=fixture(),h=generalAccountControlsHandler({backend:f.backend,origin});f.readbackFail()
 const r=await call(h,{target:member,action:'banned',hours:null,requestId:rid})
 assert.equal(r.status,503);assert.equal(r.data.confirmed,false);assert.deepEqual(f.calls(),{providerCalls:1,finishes:1})
})

const key='a'.repeat(64),now=7200000
const edge=(ip)=>({'x-forwarded-for':ip,'x-vercel-forwarded-for':ip})
test('direct trusted edge IP must match; ignores spoofed client headers and canonicalizes IP without storage',()=>{
 const ip='192.0.2.44'
 const digest=edgeNetworkKey(edge(ip),key,now)
 assert.match(digest,/^[0-9a-f]{64}$/)
 assert.notEqual(digest,ip)
 assert.equal(edgeNetworkKey({...edge(ip),'x-real-ip':'198.51.100.1','cf-connecting-ip':'203.0.113.1',device:'new-device'},key,now),digest)
 assert.equal(edgeNetworkKey({...edge(ip),'x-vercel-forwarded-for':'198.51.100.1'},key,now),null)
 for(const value of ['192.0.2.44, 198.51.100.2',' 192.0.2.44','192.0.2.44:80','fe80::1%eth0',['192.0.2.44']])assert.equal(edgeNetworkKey(edge(value),key,now),null)
 assert.equal(edgeNetworkKey({'x-forwarded-for':ip},key,now),null)
 assert.equal(edgeNetworkKey(edge('::ffff:c000:22c'),key,now),digest)
 assert.equal(edgeNetworkKey(edge('2001:0db8:0000:0000:0000:0000:0000:0001'),key,now),edgeNetworkKey(edge('2001:db8::1'),key,now))
 assert.notEqual(edgeNetworkKey(edge(ip),key,now+3600000),digest)
 assert.equal(edgeNetworkKey(edge(ip),'bad',now),null)
 const enabled={VERCEL:'1',VERCEL_ENV:'production',ARNITE_GENERAL_MODERATION_RATE_GUARD_ENABLED:'true',ARNITE_GENERAL_MODERATION_RATE_GUARD_DIRECT_EDGE_CONFIRMED:'true',ARNITE_GENERAL_MODERATION_RATE_GUARD_KEY:key}
 assert.equal(generalIngressConfigured(enabled),true)
 for(const [name,value] of [['VERCEL','0'],['VERCEL_ENV','preview'],['ARNITE_GENERAL_MODERATION_RATE_GUARD_DIRECT_EDGE_CONFIRMED','false'],['ARNITE_GENERAL_MODERATION_RATE_GUARD_KEY','bad']])assert.equal(generalIngressConfigured({...enabled,[name]:value}),false)
})
test('denied, invalid, unauthenticated and failed ingress cannot touch account moderation provider',async()=>{
 const f=fixture()
 const receive=f.backend.rpc,seen=[]
 let action='deny'
 f.backend.rpc=async(name,args)=>{
  if(name==='arnite_general_ingress_rate_admit'){
    seen.push(args)
    if(action==='deny')return {data:false}
    if(action==='authority')return {error:{code:'42501'}}
    if(action==='failure')return {error:{code:'XX000'}}
    if(action==='unexpected')return {data:'true'}
    return {data:true}
  }
  return receive(name,args)
 }
 const ingressAdmission=createGeneralIngressAdmission({backend:f.backend,secret:key,clock:()=>now})
 const h=generalAccountControlsHandler({backend:f.backend,origin,ingressAdmission})
 const change={target:member,action:'suspended',hours:3,requestId:rid}
 assert.equal((await call(h,change,{...edge('192.0.2.44'),authorization:''})).status,401)
 assert.equal((await call(h,{...change,hours:999},edge('192.0.2.44'))).status,400)
 assert.equal((await call(h,change,{'x-real-ip':'192.0.2.44'})).status,503)
 assert.equal(seen.length,0)
 const denied=await call(h,change,edge('192.0.2.44'))
 assert.equal(denied.status,429);assert.equal(denied.responseHeaders['Retry-After'],'60')
 assert.deepEqual(seen[0],{actor:owner,session_ref:sid,network_key:edgeNetworkKey(edge('192.0.2.44'),key,now),operation_kind:'write'})
 action='authority';assert.equal((await call(h,change,edge('192.0.2.44'))).status,403)
 action='failure';assert.equal((await call(h,change,edge('192.0.2.44'))).status,503)
 action='unexpected';assert.equal((await call(h,{targets:[member]},edge('192.0.2.44'))).status,503)
 assert.deepEqual(f.calls(),{providerCalls:0,finishes:0})
 const providerGetUser=f.backend.auth.getUser
 f.backend.auth.getUser=async()=>({error:{code:'AuthError'}});const count=seen.length
 assert.equal((await call(h,change,edge('192.0.2.44'))).status,401)
 assert.equal(seen.length,count)
 f.backend.auth.getUser=providerGetUser
 const providerClaims=f.backend.auth.getClaims
 f.backend.auth.getClaims=async()=>({data:{claims:{sub:owner,role:'authenticated',session_id:'spoofed'}}})
 assert.equal((await call(h,change,edge('192.0.2.44'))).status,403)
 assert.equal(seen.length,count)
 f.backend.auth.getClaims=providerClaims
 action='allow'
 assert.equal((await call(h,{targets:[member]},edge('192.0.2.44'))).status,200)
 assert.equal(seen.at(-1).operation_kind,'read')
 f.actor(owner,'aal1');assert.equal((await call(h,change,edge('192.0.2.44'))).status,428)
 assert.equal(f.calls().providerCalls,0)
 f.actor(owner);assert.equal((await call(h,change,edge('192.0.2.44'))).status,200)
 assert.equal(f.calls().providerCalls,1)
})
