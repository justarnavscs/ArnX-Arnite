import test from 'node:test'
import assert from 'node:assert/strict'
import { checkServiceHealth } from '../../scripts/check-service-health.mjs'
const html = () => new Response('<main>Arnite</main>', { headers: {'Content-Type':'text/html'} })
const json = value => Response.json(value)
function fake(responses) {
  let index = 0
  return async (url, init) => {
    assert.ok(url.startsWith('https://www.arnite.me/'))
    assert.equal(init.credentials, 'omit')
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers, undefined)
    return responses[index++]()
  }
}
test('reports only aggregate route reachability and config readiness', async () => {
  const result = await checkServiceHealth(fake([html,html,()=>json({enabled:true}),()=>json({available:true})]))
  assert.deepEqual(result,{status:'reachable',reachable:4,notReady:0,unavailable:0})
})
test('disabled optional feature is attention, not outage', async () => {
  const result=await checkServiceHealth(fake([html,html,()=>json({enabled:false}),()=>json({available:true})]))
  assert.deepEqual(result,{status:'attention',reachable:3,notReady:1,unavailable:0})
})
test('malformed / oversize / forged responses fail safely and never echo payloads', async () => {
  const result=await checkServiceHealth(fake([
    ()=>new Response('PRIVATE', {status:503}),
    ()=>{throw new Error('PRIVATE')},
    ()=>json({enabled:true,email:'PRIVATE'}),
    ()=>json({available:'x'.repeat(600)})
  ]))
  assert.deepEqual(result,{status:'unavailable',reachable:0,notReady:0,unavailable:4})
  assert.equal(JSON.stringify(result).includes('PRIVATE'),false)
})
