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

// DDL is confined to the disposable container. PostgREST can return PGRST202
// until its asynchronous schema cache reloads. Wait only on that exact code
// and only for the first read after applying the local proposal.
async function readAfterLocalDDL(read) {
  sql("notify pgrst, 'reload schema';", 'Request local schema cache refresh')
  let result = await read()
  for (let i = 0; i < 12 && result?.error?.code === 'PGRST202'; i++) {
    await sleep(500)
    result = await read()
  }
  return result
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

async function enrollAndVerify(client, friendlyName) {
  const factor=staticResult(await client.auth.mfa.enroll({factorType:'totp',issuer:'Arnite local provider test', ...(friendlyName ? {friendlyName} : {})}), 'Enroll disposable factor')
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



test('local GoTrue: pinned owner fresh proof, Co-owner native factor and protected ordinary delegation',{timeout:180000},async()=>{
 const keys=readIsolatedEnv(),admin=sessionClient(keys.admin)
 const owner=await makeAccount(admin,'co-owner-origin'), delegated=await makeAccount(admin,'co-delegate'), target=await makeAccount(admin,'co-target')
 const o=sessionClient(keys.anon), c=sessionClient(keys.anon)
 await signIn(o,owner);await signIn(c,delegated)
 sql(`update public.arnite_profiles set role='owner' where id='${owner.id}';
 update public.arnite_profiles set role='admin' where id='${delegated.id}';
 insert into public.arnite_account_acknowledgments(user_id,policy_version) values ('${owner.id}','2026-12-14'),('${delegated.id}','2026-12-14'),('${target.id}','2026-12-14');
 update arnite_private.account_policy_config set enforce_account_access=true;`,'Synthetic role baseline')
 sql(readFileSync('supabase/proposals/arnite_coowner.sql','utf8'),'Install exact local proposal')
 sql(readFileSync('supabase/proposals/arnite_managing_director.sql','utf8'),'Install exact local MD proposal')
 sql(readFileSync('supabase/proposals/arnite_staff_promotion_status.sql','utf8'),'Install read-only staff eligibility proposal')
 const status=(client,kind='co_owner',target=delegated.id)=>client.rpc('arnite_staff_promotion_status',{target,kind})
 assert.equal(staticResult(await readAfterLocalDDL(()=>status(o)),'Disabled Co-owner readiness'),'unavailable')
 sql('update arnite_private.coowner_config set enabled=true','Enable disposable gate')
 assert.equal(staticResult(await status(o),'AAL1 original owner checks readiness without a role mutation'),'needs_authenticators')
 assert.equal(staticResult(await status(o,'managing_director'),'Disabled MD readiness'),'unavailable')
 assert.equal((await status(c)).error?.code,'42501','An Admin cannot inspect staff eligibility')
 assert.equal(staticResult(await status(o,'co_owner',target.id),'Ordinary target not eligible'),'not_eligible')
 const revoked=sessionClient(keys.anon);await signIn(revoked,owner)
 const revokedClaims=staticResult(await revoked.auth.getClaims(),'Local signed disposable session')?.claims
 assert.ok(uuid.test(revokedClaims?.session_id??''))
 sql(`delete from auth.sessions where id='${revokedClaims.session_id}'`,'Revoke disposable Owner session')
 assert.ok((await status(revoked)).error,'Revoked signed session must not return eligibility')
 
 const grant=(client,promote=true)=>client.rpc('arnite_set_coowner',{target:delegated.id,expected_role:promote?'admin':'co_owner',promote})
 assert.equal((await grant(o)).error?.code,'PT428')
 const primaryOwner=await enrollAndVerify(o,'Owner fixture primary')
 assert.equal((await grant(o)).error?.code,'42501','Target needs verified TOTP')
 await enrollAndVerify(c,'Primary fixture authenticator')
 assert.equal(staticResult(await status(o),'One factor readiness'),'needs_authenticators')
 assert.equal((await grant(o)).error?.code,'42501','Only one factor does not qualify')
 await enrollAndVerify(c,'Independent backup fixture authenticator')
 assert.equal(staticResult(await status(o),'Two verified factor readiness'),'eligible')
 sql('update arnite_private.managing_director_config set enabled=true','Enable disposable MD gate')
 assert.equal(staticResult(await status(o,'managing_director'),'MD shares existing Admin readiness'),'eligible')
 sql(`update public.arnite_profiles set email='mismatch@example.invalid' where id='${delegated.id}';`,'Synthetic mismatched profile email')
 assert.equal(staticResult(await status(o),'Mismatched email readiness'),'not_eligible')
 assert.equal((await grant(o)).error?.code,'42501','Auth/profile mismatch denied')
 sql(`update public.arnite_profiles set email=(select email from auth.users where id='${delegated.id}') where id='${delegated.id}';`,'Restore synthetic profile email')
 sql(`update auth.users set is_anonymous=true where id='${delegated.id}';`,'Synthetic anonymous target')
 assert.equal((await grant(o)).error?.code,'42501','Anonymous target denied')
 sql(`update auth.users set is_anonymous=false where id='${delegated.id}';`,'Restore synthetic target')
 staticResult(await grant(o),'Fresh creator can assign existing verified synthetic Admin')
 assert.equal(staticResult(await status(o),'Promoted account no longer Admin'),'not_eligible')
 const change=(client,id,new_role)=>client.rpc('arnite_set_role',{target:id,new_role})
 staticResult(await change(c,target.id,'writer'),'Co-owner can manage ordinary role')
 assert.equal((await change(c,owner.id,'viewer')).error?.code,'42501')
 assert.equal((await change(c,delegated.id,'admin')).error?.code,'42501')
 assert.ok(Boolean((await change(c,target.id,'co_owner')).error),'No Co-owner assignment')
 assert.ok(Boolean((await grant(c,false)).error),'No self revocation or promotion')
 const fresh=sessionClient(keys.anon);await signIn(fresh,delegated)
 assert.ok(Boolean((await change(fresh,target.id,'viewer')).error),'AAL1 delegation denied')
 sql(`update auth.users set deleted_at=now() where id='${delegated.id}';`,'Synthetic deleted target')
 assert.ok(Boolean((await change(c,target.id,'viewer')).error),'Deleted provider identity denied even with old signed token')
 sql(`update auth.users set deleted_at=null where id='${delegated.id}';`,'Restore synthetic user')
 staticResult(await grant(o,false),'Only creator revokes Co-owner to Admin')

 // Caller explicitly turns on the synthetic-only extension, not a hosted flag.
 if(process.env.ARNITE_TEST_OWNER_ENTRY==='true'){
   const backupOwner=await enrollAndVerify(o,'Owner fixture independent backup');
   assert.notEqual(primaryOwner.id,backupOwner.id,'Separate disposable factors');
   sql(readFileSync('supabase/proposals/arnite_owner_entry_mfa.sql','utf8'),'Install dormant local Owner gate');
   const entry=client=>client.rpc('arnite_owner_entry_status');
   const directory=client=>client.from('arnite_profiles').select('id').eq('id',target.id);
   const freshOwner=sessionClient(keys.anon);
   const aal1=await signIn(freshOwner,owner);
   assert.equal(staticResult(await readAfterLocalDDL(()=>entry(freshOwner)),'Default off'),'disabled');
   assert.equal(staticResult(await directory(freshOwner),'Default-off directory').length,1);
   sql('update arnite_private.owner_entry_config set enabled=true','Activate only disposable local fence');
   assert.equal(staticResult(await entry(freshOwner),'Owner password session needs TOTP'),'challenge');
   assert.equal(staticResult(await directory(freshOwner),'AAL1 directory denied').length,0);
   assert.equal(staticResult(await freshOwner.from('arnite_profiles').select('id').eq('id',owner.id),'Own bootstrap retained').length,1);
   assert.equal(staticResult(await entry(c),'Other role not blanket locked'),'not-required');
   // Independent backup may supply native proof after a fresh password sign-in.
   await sleep(30000-Date.now()%30000+200);
   staticResult(await freshOwner.auth.mfa.challengeAndVerify({factorId:backupOwner.id,code:otp(backupOwner.seed)}),'Native backup verification');
   const verified=staticResult(await freshOwner.auth.getClaims(),'Signed verified claims')?.claims;
   assert.equal(verified?.aal,'aal2');
   assert.ok(uuid.test(verified?.session_id??''));
   assert.equal(staticResult(await entry(freshOwner),'Verified signed session admitted'),'verified');
   assert.equal(staticResult(await directory(freshOwner),'AAL2 directory admitted').length,1);
   const stale=sessionClient(keys.anon,aal1.access_token);
   assert.equal(staticResult(await entry(stale),'Stale token remains AAL1'),'challenge');
   assert.equal(staticResult(await directory(stale),'Stale token cannot use directory').length,0);
   sql(`delete from auth.sessions where id='${verified.session_id}'`,'Revoke synthetic AAL2 session');
   const after=await entry(freshOwner);
   assert.ok(after.error || after.data==='challenge','Revoked proof denied');
   const retry=await directory(freshOwner);
   assert.ok(retry.error || retry.data.length===0,'Revoked session cannot read directory');
   sql('update arnite_private.owner_entry_config set enabled=false','Restore only local gate off');
 }
 sql('update arnite_private.coowner_config set enabled=false','Restore disposable gate off')
})
