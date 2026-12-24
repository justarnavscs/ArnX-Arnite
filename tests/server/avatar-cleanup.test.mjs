import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avatarCleanupHandler, cleanCronAuthorization, DAILY_CLEANUP_LIMIT, runAvatarCleanup } from '../../server/avatars/cleanup.mjs'

const secret = 'fixture-0123456789abcdef-0123456789'
const good = 'Bearer ' + secret
const id = n => '30000000-0000-4000-8000-' + String(n).padStart(12,'0')
const req = (authorization=good, overrides={}) => ({ method:'GET',url:'/api/avatar-cleanup',headers:{authorization},...overrides })
const response = () => ({
  headers:{},
  setHeader(k,v){this.headers[k]=v},
  status(code){this.code=code;return this},
  json(body){this.body=body;return this},
})
async function send(handler,request=req()) {
  const out=response()
  await handler(request,out)
  assert.match(out.headers['Cache-Control'],/private, no-store/)
  return out
}

test('cron route defaults off; malformed methods, missing secret, authorization or input cannot initialize provider',async()=>{
  let builds=0
  const obtainCleanup=async()=>{builds++;return async()=>({claimed:0,completed:0,deferred:0})}
  assert.equal((await send(avatarCleanupHandler({secret,obtainCleanup}))).code,404)
  assert.equal((await send(avatarCleanupHandler({enabled:true,secret:'short',obtainCleanup}))).code,503)
  const handler=avatarCleanupHandler({enabled:true,secret,obtainCleanup})
  assert.equal((await send(handler,req(good,{method:'POST'}))).code,405)
  for(const wrong of ['', 'Bearer wrong', ['Bearer '+secret], 'Bearer '+secret+'x', 'Basic '+secret]) {
    assert.equal((await send(handler,req(wrong))).code,401)
  }
  for(const input of [{url:'/api/avatar-cleanup?id=anything'}, {query:{path:'../secret'}},{body:{candidate:id(1)}}]) {
    assert.equal((await send(handler,req(good,input))).code,400)
  }
  assert.equal(builds,0)
  assert.equal(cleanCronAuthorization(good,secret),true)
  assert.equal(cleanCronAuthorization(good.replace('Bearer ','bearer '),secret),false)
})

test('authorized cron output contains only aggregate counts, errors are generic',async()=>{
  const handler=avatarCleanupHandler({enabled:true,secret,obtainCleanup:async()=>async()=>({
    claimed:3,completed:2,deferred:1,unexpected:id(123),
  })})
  const result=await send(handler)
  assert.equal(result.code,200)
  assert.deepEqual(result.body,{claimed:3,completed:2,deferred:1})
  const failed=await send(avatarCleanupHandler({enabled:true,secret,obtainCleanup:async()=>{throw Error('sensitive provider details')}}))
  assert.equal(failed.code,503)
  assert.deepEqual(failed.body,{error:'Cleanup unavailable.'})
  assert.equal((await send(avatarCleanupHandler({enabled:true,secret,obtainCleanup:async()=>async()=>({
    claimed:61,completed:61,deferred:0,
  })}))).code,503)
})

test('daily cleanup limits workers, uses one claim, never acknowledges failed or ambiguous deletion',async()=>{
  const keys=Array.from({length:12},(_,n)=>id(n+1))
  let claims=0, lease='', running=0, max=0
  const deleteCalls=[],acknowledged=[]
  const result=await runAvatarCleanup({
    claim:async(operation,candidate,claimRef,signal)=>{
      claims++;lease=claimRef
      assert.equal(operation,'claim_daily');assert.equal(candidate,null)
      assert.match(lease,/^[0-9a-f-]{36}$/u);assert.equal(signal.aborted,false)
      return keys
    },
    remove:async(key,signal)=>{
      running++;max=Math.max(max,running);deleteCalls.push(key)
      assert.equal(signal.aborted,false)
      await new Promise(resolve=>setImmediate(resolve))
      running--
      if(key.endsWith(id(1)+'.webp')) throw Error('unconfirmed delete')
    },
    acknowledge:async(key,claimRef,signal)=>{
      assert.equal(claimRef,lease);assert.equal(signal.aborted,false)
      acknowledged.push(key)
      if(key===id(2)) throw Error('unconfirmed acknowledgment')
      if(key===id(3)) return []
      return [key]
    },
  })
  assert.equal(claims,1)
  assert.equal(max,4)
  assert.equal(deleteCalls.length,keys.length)
  assert.equal(acknowledged.includes(id(1)),false)
  assert.ok(acknowledged.includes(id(2)))
  assert.ok(acknowledged.includes(id(3)))
  assert.deepEqual(result,{claimed:12,completed:9,deferred:3})
})

test('malformed or oversized claims and cross-target IDs are never used as storage paths',async()=>{
  let deletes=0
  const io=ids=>({claim:async()=>ids,remove:async()=>{deletes++},acknowledge:async()=>[]})
  for(const ids of [[id(1),'https://bad.test/picture'], [id(1),id(1)],Array.from({length:DAILY_CLEANUP_LIMIT+1},(_,n)=>id(n+1))]) {
    await assert.rejects(runAvatarCleanup(io(ids)))
  }
  await assert.rejects(runAvatarCleanup(io([id(2)]),{candidate:id(1)}))
  assert.equal(deletes,0)
})

test('deadline prevents further deletion and leaves expired or unacknowledged rows durable',async()=>{
  let clock=0, deletes=0, acks=0
  const result=await runAvatarCleanup({
    claim:async()=>Array.from({length:10},(_,n)=>id(n+1)),
    remove:async()=>{deletes++;clock=1000},
    acknowledge:async(key)=>{acks++;return [key]},
  },{now:()=>clock,deadlineMs:500})
  assert.ok(deletes>=1 && deletes<=4)
  assert.equal(acks,0)
  assert.deepEqual(result,{claimed:10,completed:0,deferred:10})
})

test('targeted immediate cleanup claims only the exact DB-issued ID, daily empty result allocates nothing',async()=>{
  const target=id(1), calls=[]
  const result=await runAvatarCleanup({
    claim:async(operation,candidate,lease)=>{calls.push([operation,candidate,lease]);return [target]},
    remove:async(path)=>{calls.push(path)},
    acknowledge:async(key,lease)=>{assert.equal(lease,calls[0][2]);return [key]},
  },{candidate:target})
  assert.deepEqual(calls[0].slice(0,2),['claim',target])
  assert.equal(calls[1],'avatars/v1/'+target+'.webp')
  assert.deepEqual(result,{claimed:1,completed:1,deferred:0})
  assert.deepEqual(await runAvatarCleanup({claim:async()=>[],remove:async()=>assert.fail('no delete'),acknowledge:async()=>assert.fail('no ack')}),{
    claimed:0,completed:0,deferred:0,
  })
})
