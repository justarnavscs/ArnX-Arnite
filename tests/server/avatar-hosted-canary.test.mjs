import test from 'node:test'
import assert from 'node:assert/strict'
import { hostedAvatarCanaryConfig,runHostedAvatarCanary } from '../../scripts/avatar-hosted-canary.mjs'
const now=()=>Date.parse('2026-12-25T00:00:00Z')
const fixture={
  VERCEL:'1',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:'a'.repeat(40),
  VERCEL_OIDC_TOKEN:'synthetic-build-token-not-a-credential',
  ARNITE_AVATAR_HOSTED_CANARY:'true',ARNITE_AVATAR_HOSTED_CANARY_COMMIT:'a'.repeat(40),
  ARNITE_AVATAR_HOSTED_CANARY_UNTIL:'2026-12-25T00:10:00Z',
  ARNITE_AVATAR_HOSTED_CANARY_OBJECT:'00000000-0000-4000-8000-000000000001',
  ARNITE_AVATAR_ORIGIN:'https://www.arnite.me',VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture_only_not_a_real_key_000',
  ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com',ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40),
  ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',
  ARNITE_AVATAR_BLOB_STORE_ID:'store_testabc1234', BLOB_STORE_ID:'store_testabc1234'
}
const denial=async()=>{throw Object.assign(new Error('Never print provider secret sentinel'),{code:'42501'})}
const image=Buffer.from([1,2,3])
function mock(overrides={}) {
  let stored=null
  const calls=[],logs=[]
  const deps={
    identity:async()=>[{worker:'arnite_avatar_worker'}],denyAuthRead:denial,denyProfileRead:denial,denyLedgerRead:denial,
    query:async (text,values)=>{
      if(text.includes('arnite_avatar_operation')) {
        assert.equal(values[2],'read');assert.equal(values[3],null)
        assert.notEqual(values[0],values[1]);return denial()
      }
      assert.ok(['claim','ack'].includes(values[0]));assert.equal(values[1],fixture.ARNITE_AVATAR_HOSTED_CANARY_OBJECT)
      assert.match(values[2],/^[a-f0-9-]{36}$/);calls.push(values[0]);return {rows:[]}
    },
    encode:async()=>image,
    storage:{
      put:async (key,bytes)=>{assert.equal(key,'avatars/v1/'+fixture.ARNITE_AVATAR_HOSTED_CANARY_OBJECT+'.webp');stored=bytes;calls.push('put')},
      read:async()=>{calls.push('read');return stored},
      remove:async()=>{stored=null;calls.push('remove')},
    },
    anonymousDenied:async()=>true,close:async()=>calls.push('close'),...overrides
  }
  return {deps,calls,logs,log:x=>logs.push(x)}
}
test('canary default no-op uses no provider and rejects other builds and flags',async()=>{
  let calls=0
  assert.equal(await runHostedAvatarCanary({env:{},now,open:()=>{calls++},log:()=>{}}),true)
  const invalid=[
    {...fixture,VERCEL_ENV:'preview'}, {...fixture,VERCEL:'0'},
    {...fixture,VERCEL_TARGET_ENV:'preview'}, {...fixture,VERCEL_OIDC_TOKEN:undefined},
    {...fixture,ARNITE_AVATAR_HOSTED_CANARY_UNTIL:'2026-12-25T00:00:00Z'},
    {...fixture,ARNITE_AVATAR_HOSTED_CANARY_UNTIL:'2026-12-25T01:00:00Z'},
    {...fixture,ARNITE_AVATAR_HOSTED_CANARY_COMMIT:'b'.repeat(40)}, {...fixture,ARNITE_AVATAR_HOSTED_CANARY_OBJECT:'bad'},
    {...fixture,ARNITE_ACCOUNT_AVATARS:'true'}, {...fixture,VITE_ARNITE_ACCOUNT_AVATARS:'true'}, {...fixture,ARNITE_AVATAR_BLOB_CAPACITY_V3:'true'},
    {...fixture,ARNITE_AVATAR_CLEANUP_ENABLED:'true'}, {...fixture,ARNITE_AVATAR_SCOPED_WORKER:'true'},
    {...fixture,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'never-use-this'}, {...fixture,BLOB_READ_WRITE_TOKEN:'never-use-this'},
  ]
  for(const env of invalid) assert.equal(await runHostedAvatarCanary({env,now,open:()=>{calls++},log:()=>{}}),false)
  assert.equal(calls,0)
  assert.ok(hostedAvatarCanaryConfig(fixture,now()).config.worker.ssl.rejectUnauthorized)
  assert.equal(fixture.ARNITE_AVATAR_SCOPED_WORKER,undefined)
})
test('canary proves exact worker, denials, private Blob roundtrip and cleanup',async()=>{
  const {deps,calls,logs,log}=mock()
  assert.equal(await runHostedAvatarCanary({env:fixture,now,open:async()=>deps,log}),true)
  assert.deepEqual(calls,['claim','ack','read','put','read','remove','read','close'])
  assert.equal(logs.length,1);assert.match(logs[0],/PASS/)
})
test('wrong role, unexpected grants, and existing synthetic key fail before writes',async()=>{
  for(const override of [
    {identity:async()=>[{worker:'postgres'}]}, {denyAuthRead:async()=>[]},
    {storage:{read:async()=>image,put:()=>assert.fail(),remove:()=>assert.fail()}}
  ]) {
    const {deps,calls,logs,log}=mock(override)
    assert.equal(await runHostedAvatarCanary({env:fixture,now,open:async()=>deps,log}),false)
    assert.ok(!calls.includes('put'));assert.equal(calls.at(-1),'close')
    assert.ok(!logs.join(' ').includes('Never print'))
  }
})
test('ambiguous write, anonymous access, and delete failure fail safely with exact synthetic cleanup',async()=>{
  const first=mock()
  const previousPut=first.deps.storage.put
  first.deps.storage.put=async(...args)=>{await previousPut(...args);throw Error('Never print provider secret sentinel')}
  assert.equal(await runHostedAvatarCanary({env:fixture,now,open:async()=>first.deps,log:first.log}),false)
  assert.ok(first.calls.includes('remove'));assert.ok(!first.logs.join(' ').includes('Never print'))
  const second=mock({anonymousDenied:async()=>false})
  assert.equal(await runHostedAvatarCanary({env:fixture,now,open:async()=>second.deps,log:second.log}),false)
  assert.ok(second.calls.includes('remove'))
  const third=mock()
  third.deps.storage.remove=async()=>{throw Error('Never print provider secret sentinel')}
  assert.equal(await runHostedAvatarCanary({env:fixture,now,open:async()=>third.deps,log:third.log}),false)
  assert.ok(third.logs.join(' ').includes(fixture.ARNITE_AVATAR_HOSTED_CANARY_OBJECT))
  assert.ok(!third.logs.join(' ').includes('Never print'))
})
