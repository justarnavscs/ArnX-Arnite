import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'

const source = 'http://127.0.0.1:54321'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function readIsolatedEnv() {
  const path = process.env.ARNITE_LOCAL_PROVIDER_ENV
  assert.ok(typeof path === 'string' && path.startsWith(process.env.RUNNER_TEMP + '/arnite-provider-isolated/'),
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
  return fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(5500)})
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

async function signIn(client, account) {
  const data=staticResult(await client.auth.signInWithPassword({email:account.email,password:account.password}),
    'First-party password sign-in for a disposable account')
  assert.ok(Boolean(data?.session?.access_token && data.session.refresh_token),'GoTrue returned the local password session')
  return data.session
}

async function makeAccount(admin, alias) {
  const account = { email:/^fake[123]$/.test(alias)?alias+'@arnite-canary.invalid':'arnite-'+alias+'-'+randomBytes(5).toString('hex')+'@example.invalid',
    password:'Only-Fixture-42!'+randomBytes(15).toString('hex') }
  const created=staticResult(await admin.auth.admin.createUser({...account,email_confirm:true}), 'Create confirmed local fixture account')
  assert.ok(uuid.test(created?.user?.id ?? ''),'GoTrue returned a fixture account ID')
  return {...account,id:created.user.id}
}



test('isolated real GoTrue: banned password, pre-issued recovery token and retained session cannot restore access; unban permits legitimate recovery',{timeout:90000},async()=>{
 const keys=readIsolatedEnv(), admin=sessionClient(keys.admin)
 const subject=await makeAccount(admin,'restricted-target'), other=await makeAccount(admin,'normal-target')
 const beforeClient=sessionClient(keys.anon)
 const before=await signIn(beforeClient,subject)
 const issued=staticResult(await admin.auth.admin.generateLink({type:'recovery',email:subject.email}),'Generate pre-ban test recovery token without mail')
 assert.ok(Boolean(issued.properties?.hashed_token && issued.properties?.email_otp),'Provider issued test-only recovery credentials')
 staticResult(await admin.auth.admin.updateUserById(subject.id,{ban_duration:'1h'}),'Native ban on isolated synthetic user')
 const wrong=sessionClient(keys.anon)
 const bad=await wrong.auth.signInWithPassword({email:subject.email,password:'Incorrect-only-fixture-99!'})
 const valid=await sessionClient(keys.anon).auth.signInWithPassword({email:subject.email,password:subject.password})
 const unknown=await sessionClient(keys.anon).auth.signInWithPassword({email:'unregistered-'+randomBytes(4).toString('hex')+'@example.invalid',password:'Incorrect-only-fixture-99!'})
 assert.equal(valid.error?.code,'user_banned','Correct banned password denied by provider')
 assert.equal(bad.error?.code,'user_banned','Provider reports ban before checking password: UI must not disclose a different message')
 assert.equal(unknown.error?.code,'invalid_credentials')
 assert.ok(!valid.data?.session && !bad.data?.session && !unknown.data?.session,'No password session granted')
 const pending=await sessionClient(keys.anon).auth.verifyOtp({token_hash:issued.properties.hashed_token,type:'recovery'})
 const otp=await sessionClient(keys.anon).auth.verifyOtp({email:subject.email,token:issued.properties.email_otp,type:'recovery'})
 const fake=await sessionClient(keys.anon).auth.verifyOtp({email:subject.email,token:'999999',type:'recovery'})
 assert.ok(Boolean(pending.error)&&!pending.data?.session,'Valid pre-ban token hash cannot authorize recovery')
 assert.ok(Boolean(otp.error)&&!otp.data?.session,'Valid email OTP cannot authorize recovery')
 assert.ok(Boolean(fake.error)&&!fake.data?.session,'Wrong OTP cannot authorize recovery')
 // A retained bearer may be cryptographically valid, but Auth middleware must
 // refuse user retrieval and modification while the account is banned.
 assert.ok(Boolean((await beforeClient.auth.getUser(before.access_token)).error),'Banned account cannot fetch its Auth user')
 const changed='Synthetic-only-new-'+randomBytes(12).toString('hex')+'!Aa9'
 const retained=await beforeClient.auth.updateUser({password:changed})
 assert.ok(Boolean(retained.error),'Retained pre-ban recovery/sign-in bearer cannot change password')
 const recoveryRequest=await sessionClient(keys.anon).auth.resetPasswordForEmail(subject.email,{redirectTo:source})
 console.log('Provider banned recovery request status: '+(recoveryRequest.error ? 'denied' : 'accepted (email delivery not established)'))
 // The public UI intentionally masks either response; no external delivery.
 await signIn(sessionClient(keys.anon),other)
 staticResult(await admin.auth.admin.updateUserById(subject.id,{ban_duration:'none'}),'Remove isolated synthetic native ban')
 await signIn(sessionClient(keys.anon),subject)
 const failedChange=await sessionClient(keys.anon).auth.signInWithPassword({email:subject.email,password:changed})
 assert.ok(Boolean(failedChange.error),'Rejected password update did not change the credential')
 const freshLink=staticResult(await admin.auth.admin.generateLink({type:'recovery',email:subject.email}),'Generate fresh recovery after unban')
 const recovery=sessionClient(keys.anon)
 const restored=staticResult(await recovery.auth.verifyOtp({token_hash:freshLink.properties.hashed_token,type:'recovery'}),'Fresh recovery credential accepted only after unban')
 assert.ok(Boolean(restored.session?.access_token))
 staticResult(await recovery.auth.updateUser({password:changed}),'Legitimate password recovery succeeds after unban')
 staticResult(await sessionClient(keys.anon).auth.signInWithPassword({email:subject.email,password:changed}),'New password accepted after legitimate recovery')
})
