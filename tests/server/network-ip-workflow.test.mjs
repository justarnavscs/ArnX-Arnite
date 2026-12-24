import assert from 'node:assert/strict'
import test from 'node:test'
import configuredHandler, { networkIpHandler } from '../../api/network-ip.mjs'

const now = 1798000000000
const owner = { id: '10000000-0000-4000-8000-000000000001', sessionId:'10000000-0000-4000-8000-000000000002',
  creator:true, liveSession:true, policyAcknowledged:true, aal:'aal2', method:'totp', verifiedAt:now-1000 }
const id = '10000000-0000-4000-8000-000000000003'
const requestId = '10000000-0000-4000-8000-000000000004'
const ip = '192.0.2.11'
const row = { id:'ip_123', hostname:'www.arnite.me', ip, action:'log', notes:'Arnite Admin: managed IP v1' }
const external = { id:'other', hostname:'*', ip:'192.0.2.15', action:'deny', notes:'manual' }
const initial = { version:4, firewallEnabled:true, ips:[row,external] }
const req = (body, headers = {}) => ({ method:'POST', body, headers:{ origin:'https://www.arnite.me',
  'sec-fetch-site':'same-origin', 'content-type':'application/json', authorization:'Bearer mock.auth.token', ...headers } })
const change = (operation='block', extras={}) => ({ action:'change', operation, version:4, id:row.id, ip, requestId, ...extras })
async function dispatch(handler, request) {
  const headers = {}
  let status, body
  const res = { setHeader: (k,v) => { headers[k] = v }, status: v => { status=v; return res }, json: v => { body=v } }
  await handler(request,res)
  return { status, body, headers }
}
function fixture(overrides={}) {
  let config=structuredClone(initial), pending=false, patches=[], finishes=[], requests = new Set()
  const state={ providerReads:0, claims:0, authCalls:0, outcome:'applied', concurrent:false, review:true, rate:false }
  const deps={
    clock:()=>now,
    authorizeOwner:async () => { state.authCalls++; return owner },
    trustedNetwork:async()=>({ recoveryVerified:true, ownerIp:'198.51.100.1', protectedIps:['203.0.113.1'] }),
    reviewObserved:async()=>state.review,
    ledger:{
      claim:async args => { state.claims++; if (state.rate) return {status:'rate'}
        if (args.requestId && requests.has(args.requestId)) return {status:'duplicate'}
        if (pending) return {status:'busy'}
        pending=true; if(args.requestId) requests.add(args.requestId); return {status:'granted',id} },
      finish:async (claim, status) => { assert.equal(claim,id); finishes.push(status); if(status !== 'unknown') pending=false },
    },
    provider:{
      readActive:async()=>{state.providerReads++; return structuredClone(config)},
      conditionalPatch:async ({expectedVersion,patch})=>{
        if(state.concurrent) config.version++
        if(config.version!==expectedVersion) return {status:'conflict'}
        patches.push(patch)
        if(state.outcome==='timeout') throw new Error('network')
        if(state.outcome==='false-success') return {status:'applied'}
        if(patch.action==='ip.update') config.ips=config.ips.map(r=>r.id===patch.id?{id:r.id,...patch.value}:r)
        if(patch.action==='ip.remove') config.ips=config.ips.filter(r=>r.id!==patch.id)
        if(patch.action==='ip.insert') config.ips.push({ id:'ip_new',...patch.value })
        config.version++
        return {status:'applied'}
      },
    }, ...overrides,
  }
  return {state, patches, finishes, deps, getConfig:()=>config, handle:networkIpHandler(deps)}
}
test('deployed API is unavailable even for a valid owner request', async()=>{
  const res=await dispatch(configuredHandler,req(change()))
  assert.equal(res.status,503); assert.equal(res.headers['Cache-Control'],'no-store, max-age=0')
  assert.equal(res.headers['X-Robots-Tag'],'noindex, nofollow')
})
test('owner, live session, policy, fresh TOTP, trusted recovery and same origin must all hold before provider read', async()=>{
  const requests=[
    {request:req(change(),{origin:'https://example.test'}),status:403},
    {request:req(change(),{'sec-fetch-site':'cross-site'}),status:403},
    {request:req(change(),{authorization:''}),status:401},
  ]
  for(const item of requests){const f=fixture();assert.equal((await dispatch(f.handle,item.request)).status,item.status);assert.equal(f.state.providerReads,0)}
  for(const modified of [{creator:false},{liveSession:false},{policyAcknowledged:false},{verifiedAt:now-300001},{method:'password'},{aal:'aal1'}]){
    const f=fixture({authorizeOwner:async()=>({...owner,...modified})})
    assert.equal((await dispatch(f.handle,req(change()))).status,modified.creator===false||modified.liveSession===false||modified.policyAcknowledged===false?403:428)
    assert.equal(f.state.providerReads,0)
  }
  const f=fixture({trustedNetwork:async()=>({recoveryVerified:false})})
  assert.equal((await dispatch(f.handle,req(change()))).status,503)
  assert.equal(f.state.providerReads,0)
})
test('list limited to managed exact host rules, rate limit precedes provider access',async()=>{
  const f=fixture()
  assert.deepEqual((await dispatch(f.handle,req({action:'list'}))).body,{version:4,rules:[{id:row.id,ip,action:'log'}]})
  f.state.rate=true
  assert.equal((await dispatch(f.handle,req(change()))).status,429)
  assert.equal(f.state.providerReads,1)
})
test('deny requires server-reviewed evidence; protected and current owner IPs cannot be denied',async()=>{
  const f=fixture();f.state.review=false
  assert.equal((await dispatch(f.handle,req({...change(),reviewed:true}))).status,409)
  assert.deepEqual(f.patches,[])
  for(const [ownerIp,protectedIps] of [[ip,['203.0.113.1']],['198.51.100.1',['::ffff:c000:20b']]]){
    const g=fixture({trustedNetwork:async()=>({recoveryVerified:true,ownerIp,protectedIps})})
    assert.equal((await dispatch(g.handle,req(change()))).status,409)
    assert.deepEqual(g.patches,[])
  }
})
test('atomic provider conflict never publishes stale reviewed config',async()=>{
  const f=fixture();f.state.concurrent=true
  assert.equal((await dispatch(f.handle,req(change()))).status,409)
  assert.deepEqual(f.patches,[]);assert.deepEqual(f.finishes,['conflict'])
})
test('only the exact owned rule changes; provider readback, durable receipt and request replay',async()=>{
  const f=fixture()
  const res=await dispatch(f.handle,req(change()))
  assert.equal(res.status,200);assert.equal(res.body.rules[0].action,'deny')
  assert.deepEqual(f.getConfig().ips[1],external)
  assert.equal(f.patches.length,1);assert.deepEqual(f.finishes,['verified'])
  assert.equal((await dispatch(f.handle,req(change()))).status,409)
  assert.equal(f.patches.length,1)
})
test('uncertain result is not success and cannot be retried with fresh request ID',async()=>{
  for(const outcome of ['timeout','false-success']){
    const f=fixture();f.state.outcome=outcome
    assert.equal((await dispatch(f.handle,req(change()))).status,503)
    assert.deepEqual(f.finishes,['unknown'])
    assert.equal((await dispatch(f.handle,req(change('block',{requestId:'10000000-0000-4000-8000-000000000005'})))).status,409)
    assert.equal(f.patches.length,1)
  }
})
test('authorization revoked while reading provider state stops mutation',async()=>{
  let n=0
  const f=fixture({authorizeOwner:async()=>({...owner,liveSession:++n===1})})
  assert.equal((await dispatch(f.handle,req(change()))).status,428)
  assert.deepEqual(f.patches,[])
})
test('observe logs only; unrelated manual rule and CIDR cannot be changed; unblock exact managed rule',async()=>{
  const a=fixture()
  const observe=change('observe',{id:null,ip:'192.0.2.22'})
  assert.equal((await dispatch(a.handle,req(observe))).status,200)
  assert.equal(a.patches[0].value.action,'log')
  const b=fixture()
  assert.equal((await dispatch(b.handle,req(change('unblock',{id:external.id,ip:external.ip})))).status,409)
  const c=fixture()
  assert.equal((await dispatch(c.handle,req(change('observe',{id:null,ip:'0.0.0.0/0'})))).status,400)
  const d=fixture()
  assert.equal((await dispatch(d.handle,req(change('unblock')))).status,200)
  assert.deepEqual(d.getConfig().ips,[external])
})
