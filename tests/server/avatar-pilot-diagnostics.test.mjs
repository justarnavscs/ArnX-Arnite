import test from 'node:test'
import assert from 'node:assert/strict'
import { avatarPilotReporter,avatarHandler } from '../../server/avatars/handler.mjs'
import { makeScopedAvatarLedger } from '../../docs/rollouts/arnite-avatar-scoped-ledger.mjs'

const actor='00000000-0000-4000-8000-000000000001', session='00000000-0000-4000-8000-000000000002'
const secret='private-provider-sentinel'
const token='fixture-token'
const auth={
  getUser:async()=>({data:{user:{id:actor}}}),
  getClaims:async()=>({data:{claims:{sub:actor,role:'authenticated',session_id:session}}})
}
const denied=Object.assign(new Error(secret),{code:'28P01'})
test('diagnostics are allowlisted static categories and silent outside active stage',async()=>{
  const logs=[],report=avatarPilotReporter(actor,value=>logs.push(value))
  const silent=avatarPilotReporter(null,value=>logs.push(value))
  silent('auth-user-error');report(secret);report(actor);report(token)
  report('auth-user-refused')
  assert.deepEqual(logs,['Avatar pilot: auth-user-refused'])
  const ledger=makeScopedAvatarLedger({auth,query:async()=>{throw denied},report})
  const principal=await ledger.identity(token)
  await assert.rejects(ledger.operation(principal,'read'),{code:'28P01'})
  assert.deepEqual(logs,['Avatar pilot: auth-user-refused','Avatar pilot: ledger-connection'])
  const refuse=makeScopedAvatarLedger({auth:{...auth,getClaims:async()=>({error:Error(secret)})},query:()=>assert.fail('unexpected query'),report})
  assert.equal(await refuse.identity(token),null)
  assert.equal(logs.at(-1),'Avatar pilot: auth-claims-refused')
  for(const value of [secret,actor,session,token]) assert.ok(!logs.join(' ').includes(value))
})
test('handler emits static stage phase but returns existing generic error on private provider failure',async()=>{
  const logs=[],report=avatarPilotReporter(actor,value=>logs.push(value))
  const handler=avatarHandler({
    origin:'https://www.arnite.me',identity:async()=>({actor,session}),
    operation:async()=>{throw Error(secret)},encode:()=>assert.fail(),put:()=>assert.fail(),
    read:()=>assert.fail(),cleanup:()=>assert.fail(),report,
  })
  const res={setHeader(){},status(n){this.code=n;return this},json(x){this.body=x;return this}}
  await handler({method:'POST',headers:{origin:'https://www.arnite.me','content-type':'application/json',authorization:'Bearer '+token},body:{action:'read'}},res)
  assert.equal(res.code,503)
  assert.equal(res.body.error,'We could not confirm your photo. Reload before retrying.')
  assert.deepEqual(logs,['Avatar pilot: read-error'])
  assert.ok(!JSON.stringify(res).includes(secret))
})
