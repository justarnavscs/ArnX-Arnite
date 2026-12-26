import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { avatarRuntimeConfig } from '../../server/avatars/config.mjs'
const fixture={
  VERCEL:'1',VERCEL_ENV:'production',ARNITE_AVATAR_SCOPED_WORKER:'true',
  ARNITE_ACCOUNT_AVATARS:'true',VITE_ARNITE_ACCOUNT_AVATARS:'false',
  ARNITE_AVATAR_ORIGIN:'https://www.arnite.me',VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',
  VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture_only_not_a_real_key_000',
  ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com',ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40),
  ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',
  ARNITE_AVATAR_BLOB_STORE_ID:'store_testabc1234', BLOB_STORE_ID:'store_testabc1234',
  ARNITE_AVATAR_STAGE_ACCOUNT_ID:'00000000-0000-4000-8000-000000000001',
  ARNITE_AVATAR_STAGE_UNTIL:'2026-12-25T00:10:00Z',
}
const now=Date.parse('2026-12-25T00:00:00Z')
test('stage gate only authorizes synthetic UUID before expiry and never falls back to public flags',()=>{
  assert.equal(avatarRuntimeConfig(fixture,'operation',now).stageActor,fixture.ARNITE_AVATAR_STAGE_ACCOUNT_ID)
  for(const env of [
    {...fixture,ARNITE_AVATAR_STAGE_ACCOUNT_ID:''},
    {...fixture,ARNITE_AVATAR_STAGE_UNTIL:''},
    {...fixture,ARNITE_AVATAR_STAGE_ACCOUNT_ID:'not-a-uuid'},
    {...fixture,ARNITE_AVATAR_STAGE_UNTIL:'2026-12-25T01:00:00Z'},
    {...fixture,VITE_ARNITE_ACCOUNT_AVATARS:'true'},
    {...fixture,ARNITE_AVATAR_SCOPED_WORKER:'false'},
    {...fixture,ARNITE_ACCOUNT_AVATARS:'false'},
  ]) assert.equal(avatarRuntimeConfig(env,'operation',now),null)
  assert.equal(avatarRuntimeConfig(fixture,'operation',Date.parse(fixture.ARNITE_AVATAR_STAGE_UNTIL)),null)
  const clear={...fixture,ARNITE_AVATAR_STAGE_ACCOUNT_ID:undefined,ARNITE_AVATAR_STAGE_UNTIL:undefined}
  assert.equal(avatarRuntimeConfig(clear,'operation',now),null)
  // General private Blob requires explicit capacity-v3 readiness; legacy pilot stays isolated.
  assert.equal(avatarRuntimeConfig({...clear,VITE_ARNITE_ACCOUNT_AVATARS:'true'},'operation',now),null)
  assert.equal(avatarRuntimeConfig({...clear,VITE_ARNITE_ACCOUNT_AVATARS:'true',ARNITE_AVATAR_BLOB_CAPACITY_V3:'false'},'operation',now),null)
  const ready=avatarRuntimeConfig({...clear,VITE_ARNITE_ACCOUNT_AVATARS:'true',ARNITE_AVATAR_BLOB_CAPACITY_V3:'true'},'operation',now)
  assert.equal(ready.stageActor,null)
  assert.equal(ready.blobCapacityV3,true)
  assert.equal(avatarRuntimeConfig(fixture,'operation',now).blobCapacityV3,false)
  assert.equal(avatarRuntimeConfig({...fixture,ARNITE_ACCOUNT_AVATARS:'false'},'cleanup',now),null)
  assert.equal(avatarRuntimeConfig({...fixture,ARNITE_ACCOUNT_AVATARS:'false',ARNITE_AVATAR_CLEANUP_ENABLED:'true'},'cleanup',now).stageActor,null)
})
test('daily Hobby cleanup runs only exact path and independent 120s function budget',()=>{
  const config=JSON.parse(readFileSync(new URL('../../vercel.json',import.meta.url),'utf8'))
  assert.deepEqual(config.crons,[{path:'/api/avatar-cleanup',schedule:'0 21 * * *'}])
  assert.equal(config.functions['api/avatar-cleanup.mjs'].maxDuration,120)
  assert.equal(config.git.deploymentEnabled['codex/arnite-avatar-stage-launch'],false)
})

test('owner pilot requires matching public expiry only and server-only stage identity',()=>{
  const pilot={...fixture,VITE_ARNITE_AVATAR_OWNER_PILOT:'true',VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL:fixture.ARNITE_AVATAR_STAGE_UNTIL}
  assert.equal(avatarRuntimeConfig(pilot,'operation',now).stageActor,fixture.ARNITE_AVATAR_STAGE_ACCOUNT_ID)
  for(const env of [
    {...pilot,VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL:undefined},
    {...pilot,VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL:'2026-12-25T00:11:00Z'},
    {...pilot,VITE_ARNITE_AVATAR_OWNER_PILOT:'false'},
    {...pilot,VITE_ARNITE_ACCOUNT_AVATARS:'true'},
    {...pilot,ARNITE_AVATAR_STAGE_ACCOUNT_ID:undefined,ARNITE_AVATAR_STAGE_UNTIL:undefined},
  ]) assert.equal(avatarRuntimeConfig(env,'operation',now),null)
})
