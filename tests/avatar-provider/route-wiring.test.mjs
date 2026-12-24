import test from 'node:test'
import assert from 'node:assert/strict'
import { avatarRoute } from '../../server/avatars/route.mjs'
import { avatarRuntimeConfig } from '../../server/avatars/config.mjs'
import { providerFromEnv, cleanupProviderFromEnv } from '../../docs/rollouts/arnite-avatar-provider.mjs'

const fixture = {
  VERCEL:'1', VERCEL_ENV:'production', ARNITE_ACCOUNT_AVATARS:'true',
  VITE_ARNITE_ACCOUNT_AVATARS:'true', ARNITE_AVATAR_CLEANUP_ENABLED:'true',
  ARNITE_AVATAR_ORIGIN:'https://www.arnite.me', VITE_SUPABASE_URL:'https://fixtureproject.supabase.co',
  ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'sb_secret_fixture_only_not_a_real_key_000',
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
    {}, {...fixture,ARNITE_ACCOUNT_AVATARS:undefined},
    {...fixture,ARNITE_ACCOUNT_AVATARS:'TRUE'}, {...fixture,VITE_ARNITE_ACCOUNT_AVATARS:'false'},
    {...fixture,VERCEL:'0'}, {...fixture,VERCEL_ENV:'preview'}, {...fixture,VERCEL_ENV:'development'},
    {...fixture,VERCEL_TARGET_ENV:'staging'}, {...fixture,ARNITE_AVATAR_ORIGIN:undefined},
    {...fixture,ARNITE_AVATAR_ORIGIN:'https://evil.example'},
    {...fixture,VITE_SUPABASE_URL:'https://fixtureproject.supabase.co:9443/'},
    {...fixture,VITE_SUPABASE_URL:'https://fixtureproject.supabase.co/path'},
    {...fixture,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:undefined},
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

test('well-shaped but rejected Supabase key reaches Auth only, never DB or Blob; provider errors are sanitized', async () => {
  const original=globalThis.fetch
  const calls=[]
  const privateError='private-provider-sentinel-never-show'
  globalThis.fetch=async (resource, init)=>{
    const url=new URL(typeof resource==='string' ? resource : resource.url ?? String(resource))
    calls.push(url.origin+url.pathname)
    assert.equal(url.origin,'https://fixtureproject.supabase.co')
    assert.equal(url.pathname,'/auth/v1/user')
    assert.equal(new Headers(init?.headers).get('apikey'),fixture.ARNITE_AVATAR_SUPABASE_SERVICE_KEY)
    return new Response(JSON.stringify({message:privateError,error_code:'invalid_api_key'}),{status:401,headers:{'content-type':'application/json'}})
  }
  try {
    const response=await call(avatarRoute(fixture))
    assert.equal(response.code,401)
    assert.deepEqual(response.body,{error:'Sign in again to continue.'})
    assert.deepEqual(calls,['https://fixtureproject.supabase.co/auth/v1/user'])
    assert.ok(!JSON.stringify(response).includes(privateError))
    assert.ok(!JSON.stringify(response).includes(fixture.ARNITE_AVATAR_SUPABASE_SERVICE_KEY))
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
