import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { generalAccountControlsHandler } from '../../api/general-account-controls.mjs'
import { createGeneralIngressAdmission } from '../../server/general-ingress-rate.mjs'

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

test('general native ordinary-member moderation, explicit JWT and concurrent promotion boundaries', {timeout:180000},async()=>{
 const keys=readIsolatedEnv(),admin=sessionClient(keys.admin)
 const creator=await makeAccount(admin,'owner'),member=await makeAccount(admin,'member'),racer=await makeAccount(admin,'race'),pendingMember=await makeAccount(admin,'pending'),normal=await makeAccount(admin,'normal'),elevated=await makeAccount(admin,'elevated')
 const oc=sessionClient(keys.anon),mc=sessionClient(keys.anon),nc=sessionClient(keys.anon)
 const initialOwner=await signIn(oc,creator),oldMember=await signIn(mc,member),oldNormal=await signIn(nc,normal)
 const proof=await enrollAndVerify(oc)
 sql(`update public.arnite_profiles set role='owner' where id='${creator.id}';
 update public.arnite_profiles set role='moderator' where id='${elevated.id}';
 insert into public.arnite_account_acknowledgments(user_id,policy_version) select id,'2026-12-14' from public.arnite_profiles;
 select arnite_private.prepare_general_moderation('${creator.id}');
 select arnite_private.activate_general_moderation('${creator.id}');`,'Prepare isolated ordinary-member native controls')
 const origin='https://fixture.invalid',route=generalAccountControlsHandler({backend:admin,origin})
 const invoke=async(session,body,extra={})=>{let status,data;await route({method:'POST',body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+session.access_token,...extra}},{setHeader(){},status(n){status=n;return this},json(v){data=v}});return {status,data}}
 const action=(target,operation,hours=null,requestId=randomUUID())=>({target,action:operation,hours,requestId})
 const status=async(ids)=>invoke(proof.session,{targets:ids})
 let result=await status([creator.id,member.id,elevated.id])
 assert.equal(result.status,200);assert.deepEqual(result.data.allowed_ids,[member.id])
 assert.equal((await invoke(proof.session,action(creator.id,'banned'))).status,403,'Protected creator cannot be restricted')
 assert.equal((await invoke(proof.session,action(elevated.id,'banned'))).status,403,'Elevated user cannot be restricted')
 assert.equal((await invoke(oldMember,action(normal.id,'banned'))).status,428,'Unverified ordinary member cannot execute action')
 assert.equal((await invoke(initialOwner,action(member.id,'banned'))).status,428,'Fresh authenticator required')
 assert.equal((await invoke(proof.session,action(member.id,'banned'),{origin:'https://other.invalid'})).status,403,'Cross-site denied')
 const confirmed=async(target,operation,hours=null)=>{const r=await invoke(proof.session,action(target,operation,hours));assert.equal(r.status,200,'Native provider result '+operation);assert.equal(r.data.confirmed,true);assert.equal(r.data.scope,'native-provider-and-existing-session-revocation');return r}
 await confirmed(member.id,'suspended',24)
 let current=staticResult(await admin.auth.admin.getUserById(member.id),'Native suspension readback');assert.ok(Date.parse(current.user.banned_until)>Date.now()+23*3600000)
 await confirmed(member.id,'suspended',3)
 current=staticResult(await admin.auth.admin.getUserById(member.id),'Native adjusted suspension readback');assert.ok(Math.abs(Date.parse(current.user.banned_until)-Date.now()-3*3600000)<120000)
 assert.ok((await sessionClient(keys.anon).auth.signInWithPassword({email:member.email,password:member.password})).error,'Native new login denied')
 assert.ok((await sessionClient(keys.anon).auth.refreshSession({refresh_token:oldMember.refresh_token})).error,'Preexisting refresh revoked')
 const direct=await loopbackFetch(source+'/rest/v1/arnite_profiles?select=id&id=eq.'+member.id,{headers:{apikey:keys.anon,authorization:'Bearer '+oldMember.access_token}})
 assert.ok(direct.ok&&(await direct.json()).length===1,'Preissued JWT can still reach direct RLS-authorized profile; deliberately disclosed')
 assert.ok((await mc.rpc('arnite_list_device_sessions',{expected_user_id:member.id})).error,'Old device session row revoked')
 assert.ok((await oc.rpc('arnite_set_role',{target:member.id,new_role:'moderator'})).error,'No promotion while confirmed restriction active')
 await confirmed(member.id,'cleared')
 await signIn(sessionClient(keys.anon),member)
 // Competing ordinary-to-elevated promotion vs prepare. The profile row lock + pending interlock must select one winner.
 const [race,promotion]=await Promise.all([
   invoke(proof.session,action(racer.id,'banned')),oc.rpc('arnite_set_role',{target:racer.id,new_role:'moderator'})
 ])
 if(!promotion.error){
    assert.notEqual(race.status,200,'If role promotion wins, moderation must be denied')
    const r=staticResult(await admin.auth.admin.getUserById(racer.id),'Promoted target provider untouched')
    assert.ok(r.user.banned_until==null||Date.parse(r.user.banned_until)<=Date.now())
 }else{
    assert.equal(race.status,200,'If restriction prepare wins, promotion denied')
    const r=staticResult(await admin.auth.admin.getUserById(racer.id),'Ordinary race target restricted')
    assert.ok(Date.parse(r.user.banned_until)>Date.now())
    await confirmed(racer.id,'cleared')
    assert.ok(!(await oc.rpc('arnite_set_role',{target:racer.id,new_role:'moderator'})).error,'Promotion succeeds after clear')
 }
 // Native failure does not revoke a user's existing sessions; status is explicitly unconfirmed.
 const pendingClient=sessionClient(keys.anon),oldPending=await signIn(pendingClient,pendingMember)
 const failing={auth:{getUser:admin.auth.getUser.bind(admin.auth),getClaims:admin.auth.getClaims.bind(admin.auth),admin:{updateUserById:async()=>({error:{code:'fixture_failure'}})}},rpc:admin.rpc.bind(admin)}
 const failRoute=generalAccountControlsHandler({backend:failing,origin})
 const requestId=randomUUID()
 let failedStatus,failedBody
 await failRoute({method:'POST',body:action(pendingMember.id,'banned',null,requestId),headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+proof.session.access_token}},{setHeader(){},status(n){failedStatus=n;return this},json(v){failedBody=v}})
 assert.equal(failedStatus,503);assert.equal(failedBody.confirmed,false)
 assert.equal((await status([pendingMember.id])).data.restrictions[0].status,'unconfirmed')
 assert.equal(staticResult(await pendingClient.auth.getUser(oldPending.access_token),'Failure does not revoke existing session').user.id,pendingMember.id)
 assert.ok((await oc.rpc('arnite_set_role',{target:pendingMember.id,new_role:'moderator'})).error,'Pending exact target cannot be promoted')
 assert.equal(staticResult(await nc.auth.getUser(oldNormal.access_token),'Unrelated session intact').user.id,normal.id)
 const claims=staticResult(await oc.auth.getClaims(proof.session.access_token),'Owner signed proof').claims
 const changed=staticResult(await admin.auth.admin.updateUserById(pendingMember.id,{ban_duration:'876000h'}),'Exact pending native reconciliation')
 assert.equal(staticResult(await admin.rpc('arnite_general_moderation_finish',{actor:creator.id,session_ref:claims.session_id,proof:claims.amr.find(x=>x.method==='totp').timestamp,target:pendingMember.id,request_id:requestId,provider_banned_until:changed.user.banned_until}),'Pending reconcile'),'banned')
 assert.ok((await oc.rpc('arnite_set_role',{target:pendingMember.id,new_role:'moderator'})).error,'Confirmed active target still cannot be promoted')
 await confirmed(pendingMember.id,'cleared')
 assert.ok(!(await oc.rpc('arnite_set_role',{target:pendingMember.id,new_role:'moderator'})).error,'Promotion allowed after verified clear')

 // New ingress guard uses actual GoTrue-signed live sessions and the same
 // original-owner assertion; no actual provider mutation is involved here.
 const ownerClaims=staticResult(await admin.auth.getClaims(proof.session.access_token),'Guard owner claims').claims
 const ordinaryClaims=staticResult(await admin.auth.getClaims(oldNormal.access_token),'Guard ordinary claims').claims
 const network='a'.repeat(64),network2='b'.repeat(64),network3='c'.repeat(64)
 const rateArgs=(actor,session_ref,network_key,operation_kind='write')=>({actor,session_ref,network_key,operation_kind})
 const rate=(claims,key=network,kind='write')=>admin.rpc('arnite_general_ingress_rate_admit',rateArgs(claims.sub,claims.session_id,key,kind))
 assert.ok((await sessionClient(keys.anon).rpc('arnite_general_ingress_rate_admit',rateArgs(creator.id,ownerClaims.session_id,network))).error,'Anon cannot invoke the service guard')
 assert.ok((await oc.rpc('arnite_general_ingress_rate_admit',rateArgs(creator.id,ownerClaims.session_id,network))).error,'Authenticated direct RPC cannot invoke service guard')
 assert.equal((await rate(ordinaryClaims)).error?.code,'42501','Ordinary live session cannot create privileged counters')
 assert.equal((await admin.rpc('arnite_general_ingress_rate_admit',rateArgs(creator.id,randomUUID(),network))).error?.code,'42501','Unknown session cannot create counters')
 sql("do $$ begin if exists(select 1 from arnite_private.general_ingress_rate_windows) or has_table_privilege('service_role','arnite_private.general_ingress_rate_windows','insert') or has_table_privilege('authenticated','arnite_private.general_ingress_rate_windows','select') then raise exception 'Counter scope'; end if; end $$;",'Invalid sessions caused no writes and direct ledger ACL is closed')
 const second=await signIn(sessionClient(keys.anon),creator),third=await signIn(sessionClient(keys.anon),creator)
 const secondClaims=staticResult(await admin.auth.getClaims(second.access_token),'Second live owner session').claims
 const thirdClaims=staticResult(await admin.auth.getClaims(third.access_token),'Third live owner session').claims
 assert.notEqual(secondClaims.session_id,ownerClaims.session_id)
 // All concurrency checks must fall in the same real minute; never inject a
 // time parameter into the production RPC. The runner is disposable.
 const windowLeft=60000-Date.now()%60000
 if(windowLeft<20000)await sleep(windowLeft+150)
 async function countAllowed(c,key,n){
   const results=await Promise.all(Array.from({length:n},()=>rate(c,key)))
   for(const r of results)assert.equal(r.error,null,'All counter decisions return actual booleans')
   return results.filter(r=>r.data===true).length
 }
 assert.equal(await countAllowed(ownerClaims,network,13),12,'Concurrent same-session cap is atomic')
 assert.equal(await countAllowed(secondClaims,network,9),8,'Shared network cap spans verified sessions')
 assert.equal(await countAllowed(secondClaims,network2,5),4,'New network cannot reset the same session budget')
 assert.equal((await rate(thirdClaims,network3)).data,false,'New session and network cannot reset the account budget')
 assert.equal((await rate(thirdClaims,network3,'read')).data,true,'Read budget is separate')
 sql("update arnite_private.general_ingress_rate_windows set window_minute=window_minute-1;",'Expire only isolated synthetic counter windows')
 assert.equal((await rate(ownerClaims,network)).data,true,'Expired counters are pruned and next window resets safely')
 sql("do $$ begin if (select count(*) from arnite_private.general_ingress_rate_windows)<>3 then raise exception 'Prune failed'; end if; end $$;",'Only the current synthetic three-dimension windows remain')
 const guardedRoute=generalAccountControlsHandler({backend:admin,origin,
   ingressAdmission:createGeneralIngressAdmission({backend:admin,secret:'d'.repeat(64)})})
 async function guarded(session,headers){
   let status,data
   await guardedRoute({method:'POST',body:{targets:[member.id]},headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',
    authorization:'Bearer '+session.access_token,...headers}},{setHeader(){},status(n){status=n;return this},json(v){data=v}})
   return {status,data}
 }
 const headers={'x-forwarded-for':'192.0.2.44','x-vercel-forwarded-for':'192.0.2.44'}
 assert.equal((await guarded(proof.session,headers)).status,200,'Real signed owner enters guarded HTTP status path')
 assert.equal((await guarded(proof.session,{'x-forwarded-for':'192.0.2.44','x-vercel-forwarded-for':'198.51.100.10'})).status,503,'Mismatched edge values fail closed')
 assert.equal((await guarded(oldNormal,headers)).status,403,'Nonowner HTTP request denied before counter writes')
 sql(`delete from auth.sessions where id='${thirdClaims.session_id}' and user_id='${creator.id}';`,'Revoke one exact disposable owner session only')
 assert.equal((await rate(thirdClaims,network3)).error?.code,'42501','Retained signed token cannot authorize counters after session revocation')
})
