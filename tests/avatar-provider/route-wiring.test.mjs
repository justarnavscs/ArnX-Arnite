import test from 'node:test'
import assert from 'node:assert/strict'
import { avatarRoute } from '../../server/avatars/route.mjs'
import { avatarRuntimeConfig } from '../../server/avatars/config.mjs'
import { providerFromEnv, cleanupProviderFromEnv, makeScopedPostgresQuery } from '../../docs/rollouts/arnite-avatar-provider.mjs'

const fixture = {
  VERCEL:'1', VERCEL_ENV:'production', ARNITE_ACCOUNT_AVATARS:'true',
  VITE_ARNITE_ACCOUNT_AVATARS:'true', ARNITE_AVATAR_CLEANUP_ENABLED:'true', ARNITE_AVATAR_BLOB_CAPACITY_V3:'true',
  ARNITE_AVATAR_ORIGIN:'https://www.arnite.me', VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',
  ARNITE_AVATAR_SCOPED_WORKER:'true', VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture_only_not_a_real_key_000',
  ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com', ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40),
  ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',
  ARNITE_AVATAR_BLOB_STORE_ID:'store_Testabc1234', BLOB_STORE_ID:'store_Testabc1234',
}
const request = (overrides = {}) => ({
  method:'POST', headers:{ origin:'https://www.arnite.me', 'content-type':'application/json',
    'sec-fetch-site':'same-origin', authorization:'Bearer fixture-access-token' },
  body:{action:'read'}, ...overrides,
})
async function call(handler,req=request()) {
  const out = { headers:{} }
  const res = {
    setHeader(name,value){ out.headers[name.toLowerCase()] = value },
    status(code){ out.code=code; return this },
    json(data){ out.body=data; return this },
  }
  await handler(req,res)
  assert.equal(out.headers['cache-control'],'private, no-store, max-age=0')
  return out
}

test('default, malformed, wrong-typed, nonproduction and mismatched avatar settings do not import or call a provider', async () => {
  let loads=0
  const load=async()=>{ loads++; throw Error('Provider must not load') }
  const no = [
    {}, {...fixture,ARNITE_ACCOUNT_AVATARS:undefined}, {...fixture,ARNITE_AVATAR_BLOB_CAPACITY_V3:'false'},
    {...fixture,ARNITE_ACCOUNT_AVATARS:'TRUE'}, {...fixture,VITE_ARNITE_ACCOUNT_AVATARS:'false'},
    {...fixture,VERCEL:'0'}, {...fixture,VERCEL_ENV:'preview'}, {...fixture,VERCEL_ENV:'development'},
    {...fixture,VERCEL_TARGET_ENV:'staging'}, {...fixture,ARNITE_AVATAR_ORIGIN:undefined},
    {...fixture,ARNITE_AVATAR_ORIGIN:'https://evil.example'},
    {...fixture,VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co:9443/'},
    {...fixture,VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co/path'},
    {...fixture,ARNITE_AVATAR_SCOPED_WORKER:undefined},
    {...fixture,ARNITE_AVATAR_WORKER_PASSWORD:undefined},
    {...fixture,ARNITE_AVATAR_POOLER_CA:undefined},
    {...fixture,ARNITE_AVATAR_POOLER_HOST:'localhost'},
    {...fixture,VITE_SUPABASE_PUBLISHABLE_KEY:undefined},
    {...fixture,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'sb_publishable_fixture_only_not_a_real_key_000'},
    {...fixture,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'sb_secret_short'},
    {...fixture,BLOB_STORE_ID:'store_testabc1234'}, {...fixture,BLOB_READ_WRITE_TOKEN:'fixture-static'},
    {...fixture,VERCEL_BLOB_API_URL:'https://evil.example'},
  ]
  for (const env of no) {
    assert.equal(avatarRuntimeConfig(env,'operation'),null)
    assert.equal(providerFromEnv(env),null)
    const response=await call(avatarRoute(env,load))
    assert.equal(response.code,503)
    assert.deepEqual(response.body,{error:'Profile photos are not enabled.'})
  }
  const method=await call(avatarRoute(fixture,load),request({method:'GET'}))
  assert.equal(method.code,405)
  assert.equal(method.headers.allow,'POST')
  assert.equal(loads,0)
})

test('actual route uses production provider but wrong origin or absent bearer makes no network call', async () => {
  const original=globalThis.fetch
  const calls=[]
  globalThis.fetch=async resource=>{ calls.push(String(resource)); throw Error('Unexpected outbound request') }
  try {
    const route=avatarRoute(fixture)
    const first=await call(route,request({headers:{...request().headers,origin:'https://evil.example'}}))
    assert.equal(first.code,403)
    const second=await call(route,request({headers:{...request().headers,authorization:''}}))
    assert.equal(second.code,401)
    assert.deepEqual(calls,[])
  } finally { globalThis.fetch=original }
})

test('well-shaped but rejected Supabase publishable key reaches Auth only, never DB or Blob; provider errors are sanitized', async () => {
  const original=globalThis.fetch
  const calls=[]
  const privateError='private-provider-sentinel-never-show'
  globalThis.fetch=async (resource, init)=>{
    const url=new URL(typeof resource==='string' ? resource : resource.url ?? String(resource))
    calls.push(url.origin+url.pathname)
    assert.equal(url.origin,'https://abcdefghijklmnopqrst.supabase.co')
    assert.equal(url.pathname,'/auth/v1/user')
    assert.equal(new Headers(init?.headers).get('apikey'),fixture.VITE_SUPABASE_PUBLISHABLE_KEY)
    return new Response(JSON.stringify({message:privateError,error_code:'invalid_api_key'}),{status:401,headers:{'content-type':'application/json'}})
  }
  try {
    const response=await call(avatarRoute(fixture))
    assert.equal(response.code,401)
    assert.deepEqual(response.body,{error:'Sign in again to continue.'})
    assert.deepEqual(calls,['https://abcdefghijklmnopqrst.supabase.co/auth/v1/user'])
    assert.ok(!JSON.stringify(response).includes(privateError))
    assert.ok(!JSON.stringify(response).includes(fixture.VITE_SUPABASE_PUBLISHABLE_KEY))
  } finally { globalThis.fetch=original }
})

test('provider import failure is generic and cleanup flag remains independent without a valid secret/pin', async () => {
  const response=await call(avatarRoute(fixture,async()=>{throw Error('private-key-sentinel')}))
  assert.equal(response.code,503)
  assert.deepEqual(response.body,{error:'Profile photos are not enabled.'})
  assert.equal(cleanupProviderFromEnv({...fixture,ARNITE_AVATAR_ORIGIN:undefined}),null)
  assert.equal(cleanupProviderFromEnv({...fixture,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'wrong'}),null)
  const config=cleanupProviderFromEnv({...fixture,ARNITE_ACCOUNT_AVATARS:'false',VITE_ARNITE_ACCOUNT_AVATARS:'false'})
  assert.deepEqual(Object.keys(config),['cleanupDaily'])
})

test('actual worker driver options pin TLS and reject arbitrary SQL before query',async()=>{
  let options, calls=[]
  const driver=opts=>{options=opts; return {unsafe:(text,values)=>{calls.push({text,values});return Promise.resolve([{obj:{object:null}}])}}}
  const worker=avatarRuntimeConfig(fixture,'operation').worker
  const query=makeScopedPostgresQuery(worker,driver)
  assert.equal(options.username,'arnite_avatar_worker.abcdefghijklmnopqrst')
  assert.equal(options.port,6543);assert.equal(options.max,1);assert.equal(options.prepare,false);assert.equal(options.fetch_types,false)
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.servername,fixture.ARNITE_AVATAR_POOLER_HOST)
  assert.equal(options.connection.statement_timeout,'3500');assert.equal(options.query_timeout,4);assert.equal(options.cancel_timeout,1)
  await assert.rejects(query('select * from auth.users',[]))
  await assert.rejects(query('select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj',[],AbortSignal.abort()))
  assert.equal(calls.length,0)
  const text='select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj'
  const values=['00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','read',null]
  assert.deepEqual(await query(text,values),{rows:[{obj:{object:null}}]})
  assert.deepEqual(calls,[{text,values}])
})

test('stage is server-only, bounded and denies non-allowlisted online identity before data operations',async()=>{
  const actor='00000000-0000-4000-8000-000000000001'
  const other='00000000-0000-4000-8000-000000000002'
  const session='10000000-0000-4000-8000-000000000001'
  const until=new Date(Date.now()+10*60*1000).toISOString().replace(/\.\d{3}Z$/u,'Z')
  const stage={...fixture,VITE_ARNITE_ACCOUNT_AVATARS:'false',ARNITE_AVATAR_STAGE_ACCOUNT_ID:actor,ARNITE_AVATAR_STAGE_UNTIL:until}
  assert.equal(avatarRuntimeConfig(stage,'operation').stageActor,actor)
  for(const env of [
    {...stage,ARNITE_AVATAR_STAGE_ACCOUNT_ID:undefined},
    {...stage,ARNITE_AVATAR_STAGE_UNTIL:undefined},
    {...stage,ARNITE_AVATAR_STAGE_UNTIL:'2000-01-01T00:00:00Z'},
    {...stage,ARNITE_AVATAR_STAGE_UNTIL:'2099-01-01T00:00:00Z'},
    {...stage,ARNITE_AVATAR_STAGE_ACCOUNT_ID:'invalid'},
    {...stage,VITE_ARNITE_ACCOUNT_AVATARS:'true'},
    {...stage,ARNITE_ACCOUNT_AVATARS:'false'},
    {...stage,VERCEL_ENV:'preview'},
  ]) assert.equal(avatarRuntimeConfig(env,'operation'),null)
  assert.equal(avatarRuntimeConfig(fixture,'operation').stageActor,null)
  assert.ok(avatarRuntimeConfig(stage,'cleanup'))
  let selected=other, calls=0, online=0
  const provider={
    origin:stage.ARNITE_AVATAR_ORIGIN,
    identity:async()=>{online++;return {actor:selected,session}},
    operation:async(principal,action)=>{calls++;assert.equal(principal.actor,actor);assert.equal(action,'read');return {object:null}},
    encode:()=>assert.fail('unexpected encode'),put:()=>assert.fail('unexpected put'),
    read:()=>assert.fail('unexpected read'),cleanup:()=>assert.fail('unexpected cleanup')
  }
  const handler=avatarRoute(stage,async()=>({providerFromEnv:()=>provider}))
  const denied=await call(handler)
  assert.equal(denied.code,401);assert.equal(online,1);assert.equal(calls,0)
  selected=actor
  const accepted=await call(handler)
  assert.deepEqual(accepted.body,{image:null});assert.equal(accepted.code,200);assert.equal(calls,1)
  const forged=await call(handler,request({body:{action:'read',actor:other}}))
  assert.equal(forged.code,400);assert.equal(calls,1)
})


test('explicit Drive selection is fail-closed and does not use Blob write fallback or broad SQL',async()=>{
  const drive={...fixture,ARNITE_AVATAR_STORAGE_PROVIDER:'drive',ARNITE_DRIVE_AVATAR_PRIMARY:'true',ARNITE_DRIVE_AVATAR_HOSTED_PROOF:'true',
    ARNITE_AVATAR_DRIVE_SCOPED_WORKER:'true',ARNITE_AVATAR_DRIVE_WORKER_PASSWORD:'y'.repeat(40),
    ARNITE_DRIVE_AVATAR_ROOT_ID:'synthetic-root-id',ARNITE_DRIVE_AVATAR_FOLDER_ID:'synthetic-photo-folder',
    ARNITE_DRIVE_AVATAR_OWNER_ID:'00000000-0000-4000-8000-000000000001',ARNITE_DRIVE_AVATAR_SUBJECT:'123456789',
    ARNITE_DRIVE_VAULT_KEY:Buffer.alloc(32,21).toString('base64url'),ARNITE_DRIVE_VAULT_KEY_VERSION:'1',
    ARNITE_DRIVE_OAUTH_CLIENT_ID:'synthetic.apps.googleusercontent.com',ARNITE_DRIVE_OAUTH_CLIENT_SECRET:'synthetic-client-secret',
    ARNITE_DRIVE_AVATAR_LEGACY_BLOB:'true'}
  const ready=avatarRuntimeConfig(drive,'operation')
  assert.equal(ready.mode,'drive');assert.equal(ready.legacyBlob,true)
  assert.equal(ready.worker.user,'arnite_avatar_drive_worker.abcdefghijklmnopqrst')
  for(const env of [
    {...drive,ARNITE_DRIVE_AVATAR_PRIMARY:undefined},
    {...drive,ARNITE_DRIVE_AVATAR_HOSTED_PROOF:undefined},
    {...drive,ARNITE_AVATAR_DRIVE_WORKER_PASSWORD:undefined},
    {...drive,ARNITE_DRIVE_AVATAR_FOLDER_ID:undefined},
    {...drive,ARNITE_AVATAR_STORAGE_PROVIDER:'blob'},
    {...drive,ARNITE_DRIVE_VAULT_KEY:'bad'},
    {...drive,VERCEL_ENV:'preview'},
  ]){
    assert.equal(avatarRuntimeConfig(env,'operation'),null)
    assert.equal((await call(avatarRoute(env,async()=>assert.fail('disabled provider loaded')))).code,503)
  }
  let calls=0
  const q=makeScopedPostgresQuery(ready.worker,()=>({unsafe:async()=>{calls++;return [{obj:{object:null}}]}}),'drive')
  await assert.rejects(q('select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj',[]))
  await assert.rejects(q('select * from auth.users',[]));assert.equal(calls,0)
  await q('select arnite_private.avatar_drive_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj',[])
  assert.equal(calls,1)
  const original=globalThis.fetch;globalThis.fetch=()=>assert.fail('network before bearer proof')
  try{
    const denied=await call(avatarRoute(drive),request({headers:{...request().headers,authorization:''}}))
    assert.equal(denied.code,401)
  }finally{globalThis.fetch=original}
})
