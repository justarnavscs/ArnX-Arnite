import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'

const source = 'http://127.0.0.1:54321'
const dbContainer = 'supabase_db_arnite_auth_ci'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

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

function sql(statement, label) {
  // Use the exact disposable container, never a hosted URL. Discard output
  // because a database diagnostic could contain fixture token material.
  const r = spawnSync('docker',['exec','-i',dbContainer,'psql','--no-psqlrc','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],
    {input:statement,stdio:['pipe','ignore','ignore'],timeout:12000})
  assert.equal(r.status,0,label)
}

function otp(secret) {
  // Native RFC 6238 over the Auth-issued test-only, in-memory TOTP seed.
  const normalized = typeof secret==='string' ? secret.toUpperCase().replace(/=+$/u,'') : ''
  assert.ok(normalized.length >= 16 && /^[A-Z2-7]+$/.test(normalized),'GoTrue returned a valid test authenticator seed')
  let value=0, bits=0
  const decoded=[]
  for (const c of normalized) {
    value=(value<<5)|base32.indexOf(c); bits+=5
    if (bits>=8) { bits-=8; decoded.push((value>>bits)&255) }
  }
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)))
  const hash=createHmac('sha1',Buffer.from(decoded)).update(counter).digest()
  const offset=hash[hash.length-1]&15
  return String((hash.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0')
}

function staticResult(result, label) {
  const kind = result?.error?.code
  const diagnostic = typeof kind==='string' && /^[a-zA-Z0-9_]{1,80}$/.test(kind) ? ` (${kind})` : ''
  assert.ok(!result?.error,label+diagnostic)
  return result.data
}

async function enrollAndVerify(client) {
  const factor=staticResult(await client.auth.mfa.enroll({factorType:'totp',issuer:'Arnite local provider test'}), 'Enroll disposable factor')
  assert.ok(uuid.test(factor?.id ?? ''),'GoTrue returned a disposable factor ID')
  const remaining = 30000 - Date.now()%30000
  if (remaining < 2500) await sleep(remaining + 100)
  const code=otp(factor.totp?.secret)
  staticResult(await client.auth.mfa.challengeAndVerify({factorId:factor.id,code}), 'Verify disposable factor')
  const current=staticResult(await client.auth.getSession(), 'Read local verified session')?.session
  assert.ok(Boolean(current?.access_token),'A verified access token was returned')
  const claims=staticResult(await client.auth.getClaims(current.access_token), 'Verify local GoTrue access claims')?.claims
  assert.ok(claims?.aal==='aal2' && claims.amr?.some(entry=>entry.method==='totp' && typeof entry.timestamp==='number'),
    'GoTrue really signed an AAL2 session with timestamped TOTP proof')
  return { id:factor.id, seed:factor.totp.secret, session:current }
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


test('isolated real GoTrue: independent role gate preserves owner policy, refuses low/stale/revoked proof',{timeout:420000},async()=>{
 const keys=readIsolatedEnv(), admin=sessionClient(keys.admin)
 const owner=await makeAccount(admin,'role-owner'), member=await makeAccount(admin,'role-member'), manager=await makeAccount(admin,'role-admin')
 const o=sessionClient(keys.anon), m=sessionClient(keys.anon), a=sessionClient(keys.anon)
 await signIn(o,owner);await signIn(m,member);await signIn(a,manager)
 sql(`update public.arnite_profiles set role='owner' where id='${owner.id}';
 update public.arnite_profiles set role='admin' where id='${manager.id}';
 insert into public.arnite_account_acknowledgments(user_id,policy_version)
 values ('${owner.id}','2026-12-14'),('${member.id}','2026-12-14'),('${manager.id}','2026-12-14');
 update arnite_private.account_policy_config set enforce_account_access=true;`, 'Prepare isolated original role baseline')
 sql(readFileSync('supabase/proposals/arnite_role_change_step_up.sql','utf8'),'Install exact independent proposal in disposable local DB')
 const change=(c,role,target=member.id)=>c.rpc('arnite_set_role',{target,new_role:role})
 const legacy=(c,target=member.id)=>c.rpc('arnite_set_admin',{target,make_admin:true})
 staticResult(await change(o,'moderator'),'Dormant proposal does not disrupt existing authorized role change')
 staticResult(await change(o,'commenter'),'Restore ordinary role baseline')
 sql('update arnite_private.role_step_up_config set enabled=true','Enable only the isolated test gate')
 assert.equal((await change(o,'viewer')).error?.code,'PT428','Owner AAL1 denied')
 assert.equal((await legacy(o)).error?.code,'PT428','Legacy setter also hits step-up trigger')
 assert.equal((await change(a,'viewer')).error?.code,'42501','Admin direct RPC denied under owner-only enabled gate')
 assert.equal((await change(m,'viewer')).error?.code,'42501','Member direct RPC denied')
 const factor=await enrollAndVerify(o)
 staticResult(await change(o,'viewer'),'Native fresh signed TOTP allows current owner ordinary role update')
 assert.equal((await change(o,'admin',owner.id)).error?.code,'42501','Self and creator cannot be changed')
 assert.ok(Boolean((await change(o,'owner')).error),'Co-owner promotion denied')
 const old=sessionClient(keys.anon,factor.session.access_token)
 // The signature stays genuine. Wait long enough for the actual signed AMR to
 // cross the five-minute freshness bound, rather than forging a claim.
 await sleep(306000)
 assert.equal((await change(old,'commenter')).error?.code,'PT428','Actual stale signed TOTP denied')
 const remaining=30000-Date.now()%30000;if(remaining<2500)await sleep(remaining+100)
 staticResult(await o.auth.mfa.challengeAndVerify({factorId:factor.id,code:otp(factor.seed)}),'Re-verify real owner factor')
 const verified=staticResult(await o.auth.getSession(),'Read fresh role session')?.session
 assert.ok(Boolean(verified?.access_token),'Fresh access token available')
 staticResult(await change(o,'commenter'),'Fresh TOTP restores ordinary role baseline')
 const claims=staticResult(await o.auth.getClaims(verified.access_token),'Verify new signed session claims')?.claims
 assert.ok(uuid.test(claims?.session_id??''),'Current native session ID available')
 sql(`delete from auth.sessions where id='${claims.session_id}' and user_id='${owner.id}';`,'Revoke exact synthetic owner session')
 const retained=sessionClient(keys.anon,verified.access_token)
 assert.equal((await change(retained,'viewer')).error?.code,'PT428','Retained valid bearer no longer grants role mutation after session revocation')
 sql('update arnite_private.role_step_up_config set enabled=false','Restore isolated toggle off')
})
