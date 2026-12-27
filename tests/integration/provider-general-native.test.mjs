import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createClient } from '@supabase/supabase-js'
import { generalAccountControlsHandler } from '../../api/general-account-controls.mjs'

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
  if(process.env.ARNITE_PROVIDER_NATIVE_RUNTIME==='true') {
    const dbUrl=new URL(read('DB_URL'))
    assert.ok(['postgres:','postgresql:'].includes(dbUrl.protocol)&&['127.0.0.1','localhost'].includes(dbUrl.hostname)&&dbUrl.port==='54322'&&dbUrl.pathname==='/postgres'&&dbUrl.username==='postgres'&&dbUrl.password==='postgres'&&!dbUrl.search&&!dbUrl.hash,'Expect only the disposable native loopback DB')
  }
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
  // Only the exact disposable provider. Never accept a hosted URL. Child output
  // is discarded because database diagnostics can contain fixture token material.
  let r
  if(process.env.ARNITE_PROVIDER_NATIVE_RUNTIME==='true') {
    readIsolatedEnv() // re-validate both loopback endpoints before every SQL call
    const nativeSql=`import postgres from 'postgres'; import {readFileSync} from 'node:fs'; const db=postgres({host:'127.0.0.1',port:54322,database:'postgres',username:'postgres',password:'postgres',ssl:false,prepare:false,max:1,connect_timeout:3,onnotice:()=>{}}); try { await db.unsafe(readFileSync(0,'utf8'),[],{simple:true}) } finally { await db.end({timeout:1}) }`
    r=spawnSync(process.execPath,['--input-type=module','-e',nativeSql],{input:statement,stdio:['pipe','ignore','ignore'],timeout:12000,env:{PATH:process.env.PATH,NODE_ENV:'test'}})
  } else r=spawnSync('docker',['exec','-i',dbContainer,'psql','--no-psqlrc','-v','ON_ERROR_STOP=1','-U','postgres','-d','postgres'],{input:statement,stdio:['pipe','ignore','ignore'],timeout:12000})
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

test('general native ordinary-member moderation, explicit JWT and concurrent promotion boundaries', {timeout:300000},async()=>{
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
 // New independent staff delegation gate; real local GoTrue-signed JWTs.
 const delegated=[await makeAccount(admin,'delegatedadmin'),await makeAccount(admin,'delegatedmd'),await makeAccount(admin,'delegatedcoowner')]
 const subject=await makeAccount(admin,'delegatedtarget')
 sql(`create table arnite_private.coowner_config(singleton boolean primary key,creator uuid not null,enabled boolean not null);
 create table arnite_private.managing_director_config(singleton boolean primary key,creator uuid not null,enabled boolean not null);
 insert into arnite_private.coowner_config values(true,'${creator.id}',true);
 insert into arnite_private.managing_director_config values(true,'${creator.id}',true);
 alter table public.arnite_profiles drop constraint arnite_profiles_role_check;
 alter table public.arnite_profiles add constraint arnite_profiles_role_check check(role in ('owner','admin','writer','moderator','commenter','viewer','co_owner','managing_director'));
 update public.arnite_profiles set role='admin' where id='${delegated[0].id}';
 update public.arnite_profiles set role='managing_director' where id='${delegated[1].id}';
 update public.arnite_profiles set role='co_owner' where id='${delegated[2].id}';
 insert into public.arnite_account_acknowledgments(user_id,policy_version) select id,'2026-12-14' from public.arnite_profiles on conflict do nothing;`,'Install disposable role fixtures only')
 const dispatch=generalAccountControlsHandler({backend:admin,origin,staffDelegated:true})
 const callStaff=async(h,session,body)=>{let status,data;await h({method:'POST',body,headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer '+session.access_token}},{setHeader(){},status(n){status=n;return this},json(v){data=v}});return {status,data}}
 const actors=[]
 for(const staff of delegated){const c=sessionClient(keys.anon);const old=await signIn(c,staff);const mfa=await enrollAndVerify(c);actors.push({old,session:mfa.session})}
 assert.notEqual((await callStaff(dispatch,actors[0].session,action(subject.id,'banned'))).status,200,'Independent gate defaults off')
 sql("update arnite_private.staff_moderation_config set enabled=true where singleton",'Enable only isolated delegation')
 const mdDirectory=await callStaff(dispatch,actors[1].session,{directory_page:0})
 assert.equal(mdDirectory.status,200,'MD narrow ordinary directory permitted')
 assert.ok(mdDirectory.data.rows.some(x=>x.id===subject.id))
 assert.ok(mdDirectory.data.rows.every(x=>['viewer','commenter'].includes(x.role)), 'No privileged records returned')
 assert.equal((await callStaff(dispatch,actors[0].session,{directory_page:0})).status,403,'MD directory is not a new general directory grant')
 assert.equal((await callStaff(dispatch,actors[1].session,{directory_page:10000})).status,400,'Page bound')
 for(const [i,a] of actors.entries()){
   assert.equal((await callStaff(dispatch,a.old,action(subject.id,'banned'))).status,428,'AAL1 staff cannot change accounts')
   for(const p of (i===2?[creator,delegated[2]]:[creator,...delegated,elevated]))assert.equal((await callStaff(dispatch,a.session,action(p.id,'banned'))).status,403,'Peer and higher accounts protected')
   assert.equal((await callStaff(dispatch,a.session,action(subject.id,'suspended',3))).status,200)
   assert.equal((await callStaff(dispatch,a.session,action(subject.id,'cleared'))).status,200)
 }
 // Direct role-preserving hierarchy and stale bearer fences.
 sql("update arnite_private.general_moderation_audit set requested_at=requested_at-interval '2 minutes' where phase='confirmed'",'Separate synthetic prior scenario rate window')
 const roleTargets=[creator.id,...delegated.map(x=>x.id),elevated.id,subject.id]
 const oStatus=await callStaff(dispatch,proof.session,{targets:roleTargets})
 assert.deepEqual(new Set(oStatus.data.allowed_ids),new Set(roleTargets.slice(1)),'Owner direct hierarchy')
 const coStatus=await callStaff(dispatch,actors[2].session,{targets:roleTargets})
 assert.deepEqual(new Set(coStatus.data.allowed_ids),new Set([delegated[0].id,delegated[1].id,elevated.id,subject.id]),'Co-owner lower hierarchy')
 const corruptAdmin=await makeAccount(admin,'corruptadmin'),corruptMd=await makeAccount(admin,'corruptmd'),corruptCo=await makeAccount(admin,'corruptco')
 sql(`update public.arnite_profiles set role='admin' where id='${corruptAdmin.id}'; update public.arnite_profiles set role='managing_director' where id='${corruptMd.id}'; update public.arnite_profiles set role='co_owner' where id='${corruptCo.id}'; insert into public.arnite_account_acknowledgments(user_id,policy_version) select id,'2026-12-14' from public.arnite_profiles on conflict do nothing;`,'Prepare extra isolated staff targets')
 const corruptClient=sessionClient(keys.anon);await signIn(corruptClient,corruptAdmin)
 const oldAdmin=(await enrollAndVerify(corruptClient)).session,adminBearer=sessionClient(keys.anon,oldAdmin.access_token)
 const readRole=()=>loopbackFetch(source+'/rest/v1/arnite_profiles?select=id,role&id=eq.'+corruptAdmin.id,{headers:{apikey:keys.anon,Authorization:'Bearer '+oldAdmin.access_token}})
 assert.equal((await (await readRole()).json())[0].role,'admin','Before restriction, Admin role read')
 const roleBefore=await adminBearer.rpc('arnite_set_role',{target:normal.id,new_role:'commenter'})
 assert.ok(!roleBefore.error,'Admin can perform an ordinary role change before restriction')
 const beforeDraft=await adminBearer.from('arnite_posts').insert({title:'Before restriction fixture',summary:'fixture',body_html:'<p>allowed</p>',published:true})
 assert.ok(!beforeDraft.error,'Valid publication allowed before restriction')
 const ownerStaffAction=(target,operation,hours=null)=>callStaff(dispatch,proof.session,action(target,operation,hours))
 assert.equal((await ownerStaffAction(corruptAdmin.id,'banned')).status,200,'Original owner directly bans Admin')
 const adminRole=staticResult(await admin.from('arnite_profiles').select('role').eq('id',corruptAdmin.id).single(),'Retain restricted role')
 assert.equal(adminRole.role,'admin')
 await assertDeniedProfile(keys.anon,oldAdmin,corruptAdmin.id,'Stale Admin bearer cannot read directory')
 assert.ok((await adminBearer.rpc('arnite_set_role',{target:normal.id,new_role:'moderator'})).error,'Stale Admin cannot change account role')
 const draft=await adminBearer.from('arnite_posts').insert({title:'Denied stale fixture',summary:'fixture',body_html:'<p>denied</p>',published:true})
 assert.equal(draft.error?.code,'42501','Stale Admin cannot publish')
 assert.notEqual((await callStaff(dispatch,oldAdmin,action(subject.id,'banned'))).status,200,'Stale Admin cannot dispatch moderation')
 assert.ok((await sessionClient(keys.anon).auth.signInWithPassword({email:corruptAdmin.email,password:corruptAdmin.password})).error,'Restricted native sign-in denied')
 assert.equal((await ownerStaffAction(corruptAdmin.id,'cleared')).status,200)
 await assertDeniedProfile(keys.anon,oldAdmin,corruptAdmin.id,'Old bearer remains revoked after unban')
 assert.equal((await callStaff(dispatch,actors[2].session,action(corruptMd.id,'suspended',2))).status,200,'Co-owner restricts lower MD')
 assert.equal((await ownerStaffAction(corruptMd.id,'cleared')).status,200)
 assert.equal((await ownerStaffAction(corruptCo.id,'suspended',2)).status,200,'Owner directly suspends Co-owner without role demotion')
 assert.equal((await ownerStaffAction(corruptCo.id,'cleared')).status,200)
 sql('update arnite_private.managing_director_config set enabled=false','Disable MD fixture gate')
 assert.equal((await callStaff(dispatch,actors[1].session,action(subject.id,'banned'))).status,403,'Disabled MD role gate denies delegation')
 sql('update arnite_private.managing_director_config set enabled=true','Restore fixture gate')
 // Simulate ambiguous provider response, then verify original-owner reconciliation against native readback.
 const uncertainStaff={auth:{getUser:admin.auth.getUser.bind(admin.auth),getClaims:admin.auth.getClaims.bind(admin.auth),admin:{updateUserById:async(...args)=>{await admin.auth.admin.updateUserById(...args);return {error:{code:'fixture_ambiguous'}}}}},rpc:admin.rpc.bind(admin)}
 const uncertainId=randomUUID()
 assert.equal((await callStaff(generalAccountControlsHandler({backend:uncertainStaff,origin,staffDelegated:true}),actors[1].session,action(subject.id,'suspended',3,uncertainId))).status,503)
 const observed=staticResult(await admin.auth.admin.getUserById(subject.id),'Observe exact ambiguous native state').user
 const ownerArgs={owner_actor:creator.id,owner_session:claims.session_id,owner_proof:claims.amr.find(x=>x.method==='totp').timestamp,target:subject.id,request_id:uncertainId,provider_banned_until:observed.banned_until}
 assert.equal(staticResult(await admin.rpc('arnite_staff_moderation_reconcile',ownerArgs),'Owner verifies exact readback without redispatch'),'suspended')
 await confirmed(subject.id,'cleared')
 // Demotion after dispatch commit cannot retroactively undo the authorized native call, but all future calls are denied.
 const demotion={auth:{getUser:admin.auth.getUser.bind(admin.auth),getClaims:admin.auth.getClaims.bind(admin.auth),admin:{updateUserById:async(...args)=>{sql(`update public.arnite_profiles set role='viewer' where id='${delegated[0].id}'`,'Revoke role after dispatch');return admin.auth.admin.updateUserById(...args)},getUserById:admin.auth.admin.getUserById.bind(admin.auth.admin)}},rpc:admin.rpc.bind(admin)}
 assert.equal((await callStaff(generalAccountControlsHandler({backend:demotion,origin,staffDelegated:true}),actors[0].session,action(subject.id,'banned'))).status,200,'Committed dispatch completes despite later demotion')
 assert.equal((await callStaff(dispatch,actors[0].session,action(subject.id,'cleared'))).status,403,'Revoked actor cannot dispatch a new change')
 await confirmed(subject.id,'cleared')

})
