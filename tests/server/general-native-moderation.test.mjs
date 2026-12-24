import test from 'node:test'
import assert from 'node:assert/strict'
import {generalAccountControlsHandler,generalBackend} from '../../api/general-account-controls.mjs'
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
async function call(h,body,headers={}){let status,data;await h({method:'POST',body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer fixture.token.value',...headers}},{setHeader(){},status(n){status=n;return this},json(v){data=v}});return {status,data}}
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
