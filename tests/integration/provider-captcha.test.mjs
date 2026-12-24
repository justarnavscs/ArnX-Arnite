import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'

const source = 'http://127.0.0.1:54321'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function readIsolatedEnv() {
  const path = process.env.ARNITE_LOCAL_PROVIDER_ENV
  assert.ok(typeof path === 'string' && path.startsWith(process.env.RUNNER_TEMP + '/arnite-captcha-isolated/'),
    'Use the dedicated temporary runner environment')
  const lines = readFileSync(path,'utf8').split(/\r?\n/)
  const read = key => {
    const entry = lines.find(line=>line.startsWith(key+'='))
    return (entry?.slice(key.length+1) || '').replace(/^"(.*)"$/u,'$1').replace(/^'(.*)'$/u,'$1')
  }
  const api = read('API_URL')
  assert.ok(api===source || api==='http://localhost:54321','Expect only the disposable loopback API')
  const anon = read('ANON_KEY') || read('PUBLISHABLE_KEY')
  const admin = read('SERVICE_ROLE_KEY') || read('SECRET_KEY')
  assert.ok(Boolean(anon && admin && anon!==admin),'Local API and Admin credentials are present')
  return { anon, admin }
}

function loopbackFetch(input, init) {
  const target = input instanceof Request ? input.url : String(input)
  const url = new URL(target)
  assert.ok(url.origin===source && !url.username && !url.password,'Provider calls must stay on the fixed loopback origin')
  return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(18000)})
}

function sessionClient(key, accessToken) {
  return createClient(source,key,{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{ fetch:loopbackFetch, headers:accessToken ? {Authorization:'Bearer '+accessToken} : {} },
  })
}

function staticResult(result, label) {
  const kind = result?.error?.code
  const diagnostic = typeof kind==='string' && /^[a-zA-Z0-9_]{1,80}$/.test(kind) ? ` (${kind})` : ''
  assert.ok(!result?.error,label+diagnostic)
  return result.data
}

async function makeAccount(admin, alias) {
  const account = { email:/^fake[123]$/.test(alias)?alias+'@arnite-canary.invalid':'arnite-'+alias+'-'+randomBytes(5).toString('hex')+'@example.invalid',
    password:'Only-Fixture-42!'+randomBytes(15).toString('hex') }
  const created=staticResult(await admin.auth.admin.createUser({...account,email_confirm:true}), 'Create confirmed local fixture account')
  assert.ok(uuid.test(created?.user?.id ?? ''),'GoTrue returned a fixture account ID')
  return {...account,id:created.user.id}
}


const dummy='XXXX.DUMMY.TOKEN.XXXX' // Official Cloudflare test token; accepted only by public test keys.
const invalid='synthetic-invalid-test-proof'
const options = token => token ? { captchaToken: token } : {}
const authCode = result => result?.error?.code || ''
const denied = (result, label) => {
  assert.equal(authCode(result),'captcha_failed',label)
  assert.ok(!result.data?.session,label+' must not grant a session')
}
const safeEmail = label => 'arnite-captcha-'+label+'-'+randomBytes(8).toString('hex')+'@example.invalid'
const testPassword = 'Synthetic-only-42!'+randomBytes(12).toString('hex')
const attempt = (client, fixture, proof) => client.auth.signInWithPassword({...fixture, options:options(proof)})
test('isolated GoTrue enforces CAPTCHA directly, including recovery and signup; test provider modes are independent of production', {timeout:210000}, async () => {
  const mode = process.env.ARNITE_CAPTCHA_TEST_MODE
  assert.ok(['valid','spent','invalid'].includes(mode))
  const keys=readIsolatedEnv(), admin=sessionClient(keys.admin)
  const account=await makeAccount(admin,'captcha-confirmed')
  const fixture={email:account.email,password:account.password}
  denied(await attempt(sessionClient(keys.anon),fixture), 'No token: direct password API')
  // Cloudflare's always-pass dummy secret accepted arbitrary synthetic proof in the initial CI.
  // Missing-token denial is independent; invalid-token denial is exercised using the provider's
  // documented always-fail test secret, not asserted against an always-pass dummy secret.
  if(mode!=='valid') denied(await attempt(sessionClient(keys.anon),fixture,invalid), 'Provider rejected invalid proof: direct password API')
  const subject=await attempt(sessionClient(keys.anon),fixture,dummy)
  if (mode!=='valid') {
    denied(subject, 'Provider rejected token ('+mode+'): direct password API')
    denied(await sessionClient(keys.anon).auth.signUp({email:safeEmail('spent-signup'),password:testPassword,options:options(dummy)}), 'Provider rejected token ('+mode+'): signup')
    denied(await sessionClient(keys.anon).auth.resetPasswordForEmail(account.email,{redirectTo:source,...options(dummy)}), 'Provider rejected token ('+mode+'): recovery')
    denied(await sessionClient(keys.anon).auth.resend({type:'signup', email:safeEmail('spent-resend'), options:options(dummy)}), 'Provider rejected token ('+mode+'): resend')
    return
  }
  assert.ok(Boolean(staticResult(subject,'Cloudflare test provider validates password request').session?.access_token))
  const refreshed=await sessionClient(keys.anon).auth.refreshSession({refresh_token:subject.data.session.refresh_token})
  assert.ok(Boolean(staticResult(refreshed,'Existing refresh does not require a new challenge').session?.access_token))
  denied(await sessionClient(keys.anon).auth.signUp({email:safeEmail('missing-signup'),password:testPassword}), 'Signup missing token')
  denied(await sessionClient(keys.anon).auth.resetPasswordForEmail(account.email,{redirectTo:source}), 'Recovery missing token')
  denied(await sessionClient(keys.anon).auth.resend({type:'signup',email:safeEmail('missing-resend')}), 'Resend missing token')
  const created=staticResult(await sessionClient(keys.anon).auth.signUp({email:safeEmail('allowed-signup'),password:testPassword,options:options(dummy)}), 'Valid test provider signup accepted')
  assert.ok(Boolean(created.user?.id) && !created.session, 'Confirmation required; no new signup session')
  staticResult(await sessionClient(keys.anon).auth.resetPasswordForEmail(account.email,{redirectTo:source,...options(dummy)}),'Valid test provider recovery accepted')
  const link=staticResult(await admin.auth.admin.generateLink({type:'recovery',email:account.email}),'Generate isolated recovery token without external mail')
  const got=staticResult(await sessionClient(keys.anon).auth.verifyOtp({token_hash:link.properties.hashed_token,type:'recovery'}),'Pre-issued recovery credential remains verifiable')
  assert.ok(Boolean(got.session?.access_token))
})
