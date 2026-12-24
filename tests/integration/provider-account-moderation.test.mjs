import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { pushHandler } from '../../api/push.mjs'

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
  const account = { email:'arnite-'+alias+'-'+randomBytes(5).toString('hex')+'@example.test',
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

test('real isolated GoTrue: native MFA, ban denies fresh and retained sign-in, lift requires a new session, recovery remains available',
  {timeout:110000},async()=>{
    const keys=readIsolatedEnv()
    const admin=sessionClient(keys.admin)
    const creator=await makeAccount(admin,'creator')
    const member=await makeAccount(admin,'member')
    const creatorClient=sessionClient(keys.anon), memberClient=sessionClient(keys.anon)
    await signIn(creatorClient,creator)
    const enrolled=await enrollAndVerify(creatorClient)
    const oldMember=await signIn(memberClient,member)
    sql(`update public.arnite_profiles set role='owner' where id='${creator.id}';
      insert into public.arnite_account_acknowledgments(user_id,policy_version)
        values ('${creator.id}','2026-12-14'),('${member.id}','2026-12-14');
      update arnite_private.account_policy_config set enforce_account_access=true;
      select arnite_private.bind_arnite_creator('${creator.id}');
      select arnite_private.enable_account_control('${creator.id}');`, 'Bind and enable only the disposable operator fixtures')

    // Test the actual combined application handler, not a decoded token fixture.
    // This backend is loopback-only, has no real VAPID key or subscriptions, and
    // the injected transport refuses any attempted network delivery.
    const broadcast = async (session, flags) => {
      const site = 'https://www.arnite.me'
      const req = { method:'POST', headers:{origin:site,'content-type':'application/json',
        authorization:'Bearer '+session.access_token}, body:{
        action:'broadcast', kind:'update', title:'Synthetic notification', body:'Local provider fixture', requestId:randomUUID(),
      } }
      const report={}
      const res = { setHeader(){}, status(value){report.status=value;return this}, json(value){report.body=value} }
      await pushHandler({ backend:admin, settings:{origin:site,vapid:{publicKey:'fixture'}},
        delivery:async()=>{throw new Error('No outbound push delivery in the isolated rehearsal')}, ...flags })(req,res)
      return report
    }
    const onlyPassword=await signIn(sessionClient(keys.anon),creator)
    sql("update arnite_private.private_session_rollout set enforce_verified_session=true;",'Enable the verified-identity gate only on the disposable runner')
    assert.equal((await broadcast(onlyPassword,{})).status,403,'Legacy service claims must not bypass activated verified identity')
    const transitional=await broadcast(onlyPassword,{strictSessionEnabled:true})
    assert.equal(transitional.status,200,'A real signed, live verified session can submit the compatibility claim before the MFA switch closes')
    assert.equal(transitional.body.attempted,0,'Do not deliver a real browser alert')
    sql("update arnite_private.push_step_up_rollout set legacy_allowed=false; update arnite_private.push_broadcasts set created_at=statement_timestamp()-interval '6 minutes';",
      'Close compatibility and age only the synthetic send guard')
    assert.equal((await broadcast(onlyPassword,{strictSessionEnabled:true})).status,503,'Identity-only sending cannot reopen closed legacy mode')
    assert.equal((await broadcast(onlyPassword,{strictSessionEnabled:true,stepUpEnabled:true})).status,428,'Native AAL1 still cannot claim after MFA becomes required')
    const protectedSend=await broadcast(enrolled.session,{strictSessionEnabled:true,stepUpEnabled:true})
    assert.equal(protectedSend.status,200,'Native current AAL2 plus approved verified identity can claim')
    assert.equal(protectedSend.body.attempted,0,'Protected rehearsal never sends an alert')

    const oldActor = sessionClient(keys.anon,enrolled.session.access_token)
    const change=(client, operation, hours=null)=>client.rpc('arnite_restrict_account',{
      p_target:member.id,p_operation:operation,p_hours:hours,
    })
    staticResult(await change(creatorClient,'banned'), 'Ban succeeds only with a native locally verified creator')
    assert.ok(Boolean((await memberClient.auth.getUser(oldMember.access_token)).error), 'Native /user rejects the removed session')
    assert.ok(Boolean((await sessionClient(keys.anon).auth.refreshSession({refresh_token:oldMember.refresh_token})).error),
      'Native refresh denies the old session')
    const freshDuringBan=await sessionClient(keys.anon).auth.signInWithPassword({email:member.email,password:member.password})
    assert.ok(Boolean(freshDuringBan.error) && !freshDuringBan.data?.session,'Real custom Auth hook denies another valid password login')
    await assertDeniedProfile(keys.anon,oldMember,member.id,'Past JWT must not read a private profile while banned')
    const unaffected=staticResult(await creatorClient.auth.getUser(enrolled.session.access_token), 'Unrestricted creator still has an active hosted-style session')
    assert.equal(unaffected.user?.id===creator.id,true)

    staticResult(await change(creatorClient,'cleared'), 'Verified creator lifts the ban')
    assert.ok(Boolean((await memberClient.auth.getUser(oldMember.access_token)).error),'Lifting the ban must not restore the original session')
    await assertDeniedProfile(keys.anon,oldMember,member.id,'Lifting ban must still deny read with old JWT')
    const freshMemberClient=sessionClient(keys.anon)
    const freshMember=await signIn(freshMemberClient,member)
    assert.ok(freshMember.access_token!==oldMember.access_token,'The new login yields a different access token')
    const ownProfile=staticResult(await freshMemberClient.from('arnite_profiles').select('id').eq('id',member.id).single(),
      'Only a freshly authenticated member can read the private profile')
    assert.equal(ownProfile?.id===member.id,true)
    staticResult(await sessionClient(keys.anon).auth.resetPasswordForEmail(creator.email,{redirectTo:source}),
      'Password recovery request stays available, routed only to local mail')

    staticResult(await admin.auth.admin.mfa.deleteFactor({id:enrolled.id,userId:creator.id}),
      'Local Admin removes only the disposable authenticator for recovery rehearsal')
    const oldPermission=await change(oldActor,'suspended',1)
    assert.equal(oldPermission.error?.code,'PT428','Removing the factor invalidates old sensitive-action proof')
    const replacementClient=sessionClient(keys.anon)
    await signIn(replacementClient,creator)
    const noReplacement=await change(replacementClient,'suspended',1)
    assert.equal(noReplacement.error?.code,'PT428','Fresh password login succeeds but is not a substitute for TOTP')
    await enrollAndVerify(replacementClient)
    staticResult(await change(replacementClient,'suspended',1),'Recovery restored real guarded access only after a replacement factor')
    assert.ok(Boolean((await freshMemberClient.auth.getUser(freshMember.access_token)).error),'New suspension revokes the newer member session too')
  })
