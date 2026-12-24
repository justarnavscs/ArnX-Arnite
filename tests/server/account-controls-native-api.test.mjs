import test from 'node:test'
import assert from 'node:assert/strict'
import { accountControlsHandler, accountControlsBackend } from '../../api/account-controls.mjs'
const owner='00000000-0000-4000-8000-000000000001', member='00000000-0000-4000-8000-000000000002', normal='00000000-0000-4000-8000-000000000003', sid='00000000-0000-4000-8000-000000000004', reqId='00000000-0000-4000-8000-000000000005'
const origin='https://www.arnite.me'
function fixture(){
 let actor=owner,aal='aal2',enabled=true,pending=false,providerError=false,confirmationError=false,action,mutations=0
 const backend={auth:{getUser:async()=>({data:{user:{id:actor}}}),getClaims:async()=>({data:{claims:{sub:actor,role:'authenticated',aal,session_id:sid,amr:[{method:'totp',timestamp:Math.floor(Date.now()/1000)}]}}}),admin:{updateUserById:async(id,{ban_duration})=>{mutations++;if(providerError)return {error:{code:'fail'}};return {data:{user:{id,banned_until:ban_duration==='none'?null:new Date(Date.now()+Number(ban_duration.slice(0,-1))*3600000).toISOString()}}}}}},
 rpc:async(name,args)=>{
 if(name.endsWith('_status'))return actor!==owner?{error:{code:'42501'}}:{data:{enabled,canary:true,allowed_ids:args.targets.includes(member)?[member]:[],restrictions:pending?[{id:member,status:'unconfirmed'}]:[]}}
 if(name.endsWith('_begin')){if(pending)return {error:{code:'PT409'}};action=args.action;pending=true;return {data:action==='cleared'?'pending_clear':'pending_restrict'}}
 if(name.endsWith('_finish')){pending=false;return {data:action}}
 if(name.endsWith('_verify_confirmation'))return {data:!confirmationError}
 throw Error(name)
 }}
 return {backend,change:(a,b,e)=>{actor=a;aal=b;enabled=e},fail:()=>{providerError=true},failConfirmation:()=>{confirmationError=true},count:()=>mutations}
}
async function call(handler,body,headers={},method='POST'){
 let status,data;const res={setHeader(){},status(n){status=n;return this},json(v){data=v}}
 await handler({method,body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer fixture.token.value',...headers}},res)
 return {status,data}
}
test('owner-only native HTTP adapter defaults off, verifies origin, identity, exact target and pending result',async()=>{
 assert.equal(accountControlsBackend({}),null)
 assert.equal((await call(accountControlsHandler(),{targets:[member]})).status,503)
 const f=fixture(), h=accountControlsHandler({backend:f.backend,origin})
 const change={target:member,action:'suspended',hours:3,requestId:reqId}
 assert.equal((await call(h,change,{origin:'https://other.invalid'})).status,403)
 assert.equal((await call(h,change,{'sec-fetch-site':'cross-site'})).status,403)
 assert.equal((await call(h,change,{authorization:''})).status,401)
 assert.equal((await call(h,{...change,target:normal})).status,403)
 assert.equal((await call(h,{targets:[member,normal]})).data.allowed_ids.length,1)
 f.change(normal,'aal2',true)
 assert.equal((await call(h,{targets:[member]})).status,403)
 assert.equal((await call(h,change)).status,403)
 f.change(owner,'aal1',true)
 assert.equal((await call(h,change)).status,428)
 assert.equal(f.count(),0)
 f.change(owner,'aal2',true)
 assert.equal((await call(h,{...change,hours:721})).status,400)
 assert.equal((await call(h,change)).data.status,'suspended')
 assert.equal((await call(h,{...change,action:'cleared',hours:null})).data.status,'cleared')
 f.fail()
 assert.equal((await call(h,change)).status,503)
 assert.equal((await call(h,{targets:[member]})).data.restrictions[0].status,'unconfirmed')
 assert.equal((await call(h,change)).status,409)
 f.change(owner,'aal2',false)
 assert.equal((await call(h,change)).status,403)
})

test('native success without independent zero-session readback cannot report success',async()=>{
 const f=fixture(),h=accountControlsHandler({backend:f.backend,origin});f.failConfirmation();
 const r=await call(h,{target:member,action:'banned',hours:null,requestId:reqId});assert.equal(r.status,503);assert.equal(r.data.confirmed,false);assert.equal(f.count(),1)
})
