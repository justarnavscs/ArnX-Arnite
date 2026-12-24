import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { createCanaryPhase2Handler } from '../fixtures/canary-phase2-handler.mjs'
import { accountControlsHandler } from '../../api/account-controls.mjs'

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
  return { id:factor.id, session:current }
}

async function signIn(client, account) {
  const data=staticResult(await client.auth.signInWithPassword({email:account.email,password:account.password}),
    'First-party password sign-in for a disposable account')
  assert.ok(Boolean(data?.session?.access_token && data.session.refresh_token),'GoTrue returned the local password session')
  return data.session
}

async function makeAccount(admin, alias) {
  const account = { email:/^fake[123]$/.test(alias)?alias+'@arnite-canary.invalid':'arnite-'+alias+'-'+randomBytes(5).toString('hex')+'@example.test',
    password:'Only-Fixture-42!'+randomBytes(15).toString('hex') }
  const created=staticResult(await admin.auth.admin.createUser({...account,email_confirm:true}), 'Create confirmed local fixture account')
  assert.ok(uuid.test(created?.user?.id ?? ''),'GoTrue returned a fixture account ID')
  return {...account,id:created.user.id}
}

async function assertDeniedProfile(key, session, subject, label) {
  const response = await loopbackFetch(source+'/rest/v1/arnite_profiles?select=id&id=eq.'+subject,{
    headers:{apikey:key,Authorization:'Bearer '+session.access_token}
  })
  if ([401,403].includes(response.status)) return
  const value = await response.json()
  assert.ok(response.ok && Array.isArray(value) && value.length===0,label)
}

test('native hosted-style GoTrue admin ban with isolated canary-only retained-token guard', {timeout:110000},async()=>{
 const keys=readIsolatedEnv()
 const admin=sessionClient(keys.admin)
 const creator=await makeAccount(admin,'owner')
 const members=await Promise.all([1,2,3].map(n=>makeAccount(admin,'fake'+n)))
 const normal=await makeAccount(admin,'noncanary')
 const creatorClient=sessionClient(keys.anon)
 await signIn(creatorClient,creator)
 const proof=await enrollAndVerify(creatorClient)
 const memberClients=members.map(()=>sessionClient(keys.anon))
 const memberSessions=await Promise.all(members.map((m,i)=>signIn(memberClients[i],m)))
 const observerClient=sessionClient(keys.anon),observer=await signIn(observerClient,normal)
 sql(`update public.arnite_profiles set role='owner' where id='${creator.id}';
 update public.arnite_profiles set display_name='Fake 1' where id='${members[0].id}';
 update public.arnite_profiles set display_name='Fake 2' where id='${members[1].id}';
 update public.arnite_profiles set display_name='Fake 3' where id='${members[2].id}';
 insert into public.arnite_account_acknowledgments(user_id,policy_version) select id,'2026-12-14' from public.arnite_profiles;
 select arnite_private.prepare_canary_phase1('${creator.id}',array['${members[0].id}'::uuid,'${members[1].id}'::uuid,'${members[2].id}'::uuid]);
 select arnite_private.activate_canary_phase2('${creator.id}');`,'Prepare and enable only disposable canary fixtures')
 const origin='https://fixture.invalid',handle=createCanaryPhase2Handler({backend:admin,origin})
 const route=accountControlsHandler({backend:admin,origin})
 const callRoute=async(session,body)=>{let status,data;await route({method:'POST',body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+session.access_token}},{setHeader(){},status(n){status=n;return this},json(v){data=v}});return {status,data}}
 const status=await callRoute(proof.session,{targets:[members[0].id,normal.id]})
 assert.equal(status.status,200); assert.deepEqual(status.data.allowed_ids,[members[0].id]);
 assert.equal((await callRoute(memberSessions[0],{targets:[members[0].id]})).status,403)
 assert.equal((await callRoute(proof.session,{target:normal.id,action:'banned',hours:null,requestId:randomUUID()})).status,403)
 const invoke=(session,target,action,hours=null)=>handle(new Request(origin+'/test',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+session.access_token},body:JSON.stringify({target,action,hours,requestId:randomUUID()})}))
 assert.equal((await invoke(proof.session,normal.id,'banned')).status,403)
 assert.equal((await invoke(memberSessions[0],members[1].id,'banned')).status,428)
 for(const [n,action,hours] of [[0,'suspended',24],[1,'banned',null]]){
   const inFlight=sessionClient(keys.anon)
   const [change,racingLogin]=await Promise.all([
     callRoute(proof.session,{target:members[n].id,action,hours,requestId:randomUUID()}),
     inFlight.auth.signInWithPassword({email:members[n].email,password:members[n].password})
   ])
   assert.equal(change.data?.confirmed,true,'Native provider and existing revocation transaction confirmed')
   assert.equal(change.data.scope,'native-provider-and-revocation-transaction')
   if(racingLogin.data?.session){
     // A pre-ban sign-in may have completed concurrently; guarded profiles must remain denied.
     await assertDeniedProfile(keys.anon,racingLogin.data.session,members[n].id,'Concurrent session guarded profile denied')
   }
   assert.equal(change.status,200,`Native ${action} confirmed by actual provider/database`)
   assert.equal((await callRoute(proof.session,{targets:[members[n].id]})).data.restrictions[0].status,action,'Fresh provider status matches ledger')
   if(n===0){
     const [shortened]=await Promise.all([
      callRoute(proof.session,{target:members[n].id,action:'suspended',hours:3,requestId:randomUUID()}),
      sessionClient(keys.anon).auth.signInWithPassword({email:members[n].email,password:members[n].password})
    ])
    assert.equal(shortened.status,200,'Native active suspension shortened to custom duration')
     const current=staticResult(await admin.auth.admin.getUserById(members[n].id),'Native provider expiry readback')
     const remaining=Date.parse(current.user?.banned_until??'')-Date.now()
     assert.ok(Number.isFinite(remaining)&&Math.abs(remaining-3*3600000)<120000,'Native provider readback confirms custom shortened 3-hour expiry (remaining minutes: '+Math.round(remaining/60000)+')')
   }
   assert.ok(Boolean((await sessionClient(keys.anon).auth.signInWithPassword({email:members[n].email,password:members[n].password})).error),'Native fresh password denied')
   assert.ok(Boolean((await memberClients[n].auth.getUser(memberSessions[n].access_token)).error),'Stale session Auth user denied')
   assert.ok(Boolean((await sessionClient(keys.anon).auth.refreshSession({refresh_token:memberSessions[n].refresh_token})).error),'Revoked refresh denied')
   await assertDeniedProfile(keys.anon,memberSessions[n],members[n].id,'Retained JWT denied by additive table guard')
   assert.ok((await memberClients[n].rpc('arnite_list_device_sessions',{expected_user_id:members[n].id})).error,'Confirmed restriction old device access denied')
   const [cleared]=await Promise.all([
     callRoute(proof.session,{target:members[n].id,action:'cleared',hours:null,requestId:randomUUID()}),
     sessionClient(keys.anon).auth.signInWithPassword({email:members[n].email,password:members[n].password})
   ])
   assert.equal(cleared.status,200,'Native provider unban confirmed; concurrent legitimate fresh login may occur')
   assert.deepEqual((await callRoute(proof.session,{targets:[members[n].id]})).data.restrictions,[],'Cleared status does not imply no legitimate fresh session')
   await assertDeniedProfile(keys.anon,memberSessions[n],members[n].id,'Clearing does not revive retained JWT')
   await signIn(sessionClient(keys.anon),members[n])
 }
 await signIn(sessionClient(keys.anon),members[2])
 await signIn(sessionClient(keys.anon),normal)
 // Inject only the provider mutation failure; real SQL and Auth reads still execute.
 const failing={
   auth:{getUser:admin.auth.getUser.bind(admin.auth),getClaims:admin.auth.getClaims.bind(admin.auth),admin:{updateUserById:async()=>({error:{code:'fixture_failure'}})}},
   rpc:admin.rpc.bind(admin)
 }
 const failHandle=createCanaryPhase2Handler({backend:failing,origin})
 const pendingId=randomUUID()
 const pending=await failHandle(new Request(origin+'/test',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+proof.session.access_token},body:JSON.stringify({target:members[2].id,action:'banned',hours:null,requestId:pendingId})}))
 assert.equal(pending.status,503,'Native provider failure remains explicitly not confirmed')
 assert.equal((await pending.json()).confirmed,false)
 const pstatus=await callRoute(proof.session,{targets:[members[2].id]});assert.equal(pstatus.data.restrictions[0].status,'unconfirmed')
 const freshWhilePending=sessionClient(keys.anon)
 const pendingSession=await signIn(freshWhilePending,members[2])
 await assertDeniedProfile(keys.anon,pendingSession,members[2].id,'Pending new session denied profile')
 assert.ok(Boolean((await freshWhilePending.rpc('arnite_security_activity',{p_expected_user_id:members[2].id,p_site_wide:false})).error),'Pending new session denied own audit')
 assert.equal(staticResult(await admin.rpc('arnite_canary_phase2_actor_allowed',{actor:members[2].id}),'Service route guard'),false)
 assert.equal(staticResult(await admin.rpc('arnite_canary_phase2_actor_allowed',{actor:normal.id}),'Noncanary service guard'),true)
 // Check all three #81 RPCs for retained and pending-fresh tokens using real native Auth.
 const sessionId=s=>JSON.parse(Buffer.from(s.access_token.split('.')[1],'base64url')).session_id
 for(const [device,s] of [[memberClients[2],memberSessions[2]]]){
   const subject=members[2].id,sid=sessionId(s)
   assert.ok((await device.rpc('arnite_list_device_sessions',{expected_user_id:subject})).error,'Canary device list denied')
   assert.ok((await device.rpc('arnite_end_device_session',{expected_user_id:subject,expected_session_id:sid,target_session_id:sessionId(observer)})).error,'Canary single device revoke denied')
   assert.ok((await device.rpc('arnite_end_other_device_sessions',{expected_user_id:subject,expected_session_id:sid})).error,'Canary other devices revoke denied')
 }
 // Unmodified Active Devices helper intentionally permits a NEW pending-failure session's own devices.
 const pendingOwn=staticResult(await freshWhilePending.rpc('arnite_list_device_sessions',{expected_user_id:members[2].id}),'Unconfirmed failure pending fresh device access is possible')
 assert.ok(pendingOwn.some(x=>x.session_id===sessionId(pendingSession)))
 const freshOther=await signIn(sessionClient(keys.anon),members[2])
 assert.equal(staticResult(await freshWhilePending.rpc('arnite_end_device_session',{expected_user_id:members[2].id,expected_session_id:sessionId(pendingSession),target_session_id:sessionId(freshOther)}),'Pending own-device revoke still possible'),1)
 await signIn(sessionClient(keys.anon),members[2])
 assert.ok(staticResult(await freshWhilePending.rpc('arnite_end_other_device_sessions',{expected_user_id:members[2].id,expected_session_id:sessionId(pendingSession)}),'Pending other-device revoke still possible')>=1)
 const allowedDevices=staticResult(await observerClient.rpc('arnite_list_device_sessions',{expected_user_id:normal.id}),'Noncanary same-account devices still allowed')
 assert.ok(allowedDevices.some(x=>x.session_id===sessionId(observer)))
 const second=await signIn(sessionClient(keys.anon),normal)
 assert.equal(staticResult(await observerClient.rpc('arnite_end_device_session',{expected_user_id:normal.id,expected_session_id:sessionId(observer),target_session_id:sessionId(second)}),'Noncanary can revoke other device'),1)
 await signIn(sessionClient(keys.anon),normal)
 assert.ok(staticResult(await observerClient.rpc('arnite_end_other_device_sessions',{expected_user_id:normal.id,expected_session_id:sessionId(observer)}),'Noncanary can revoke other devices')>=1)
 const kept=staticResult(await observerClient.auth.getUser(observer.access_token),'Noncanary session remains intact')
 assert.equal(kept.user.id,normal.id)
 const provider=staticResult(await admin.auth.admin.updateUserById(members[2].id,{ban_duration:'876000h'}),'Reconcile exact synthetic native restriction')
 const claims=staticResult(await creatorClient.auth.getClaims(proof.session.access_token),'Fresh signed owner proof').claims
 const args={actor:creator.id,session_ref:sessionId(proof.session),proof:claims.amr.find(x=>x.method==='totp').timestamp,target:members[2].id,request_id:pendingId,provider_banned_until:provider.user.banned_until}
 assert.equal(staticResult(await admin.rpc('arnite_canary_phase2_finish',args),'Reconcile exact pending transaction'),'banned')
 assert.equal((await callRoute(proof.session,{target:members[2].id,action:'cleared',hours:null,requestId:randomUUID()})).status,200,'Reconciled synthetic account cleared')
 await signIn(sessionClient(keys.anon),members[2])
})
