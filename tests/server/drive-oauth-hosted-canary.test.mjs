import test from 'node:test'
import assert from 'node:assert/strict'
import {hostedDriveCanaryConfig,runHostedDriveCanary} from '../../scripts/drive-oauth-hosted-canary.mjs'
import {driveGatewayConfig} from '../../server/drive-oauth-config.mjs'
const now=()=>Date.parse('2026-12-25T00:00:00Z')
const host='aws-0-ap-northeast-1.pooler.supabase.com',ref='abcdefghijklmnopqrst'
const fixture={VERCEL:'1',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:'a'.repeat(40),
 ARNITE_DRIVE_OAUTH_HOSTED_CANARY:'true',ARNITE_DRIVE_OAUTH_HOSTED_CANARY_COMMIT:'a'.repeat(40),ARNITE_DRIVE_OAUTH_HOSTED_CANARY_UNTIL:'2026-12-25T00:10:00Z',
 VITE_SUPABASE_URL:'https://'+ref+'.supabase.co',ARNITE_DRIVE_DB_URL:'postgresql://arnite_drive_gateway.'+ref+':synthetic-password@'+host+':5432/postgres',
 ARNITE_AVATAR_POOLER_HOST:host,ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----'}
const denial=async()=>{throw Object.assign(Error('private credential sentinel'),{code:'42501'})}
function mock(){
 const calls=[],logs=[]
 const identity={worker:'arnite_drive_gateway',session_role:'arnite_drive_gateway',rolcanlogin:true,rolsuper:false,rolcreaterole:false,rolcreatedb:false,rolinherit:false,rolreplication:false,rolbypassrls:false}
 const gateway=Object.fromEntries(['status','start','lookup','consume','vault'].map(op=>[op,async input=>{assert.notEqual(input.owner,input.session);calls.push(op);await denial()}]))
 return {calls,logs,log:x=>logs.push(x),deps:{identity:async()=>[identity],membership:async()=>[{memberships:0}],
  permission:async signature=>[{permitted:/drive_gateway_start|drive_gateway_status|drive_callback_lookup|drive_callback_consume|drive_callback_vault_insert/.test(signature)}],
  denyAuthRead:denial,denyProfileRead:denial,denyConfigRead:denial,denyStateRead:denial,denyVaultRead:denial,gateway,close:async()=>calls.push('close')}}
}
test('default canary no-op, exact commit/expiry/production/flags and pinned TLS',async()=>{
 let calls=0
 assert.equal(await runHostedDriveCanary({env:{},now,open:()=>calls++,log:()=>{}}),true)
 for(const env of [
  {...fixture,VERCEL_ENV:'preview'}, {...fixture,ARNITE_DRIVE_OAUTH_HOSTED_CANARY_COMMIT:'b'.repeat(40)},
  {...fixture,ARNITE_DRIVE_OAUTH_HOSTED_CANARY_UNTIL:'2026-12-25T00:00:00Z'},{...fixture,ARNITE_DRIVE_OAUTH_HOSTED_CANARY_UNTIL:'2026-12-25T00:21:00Z'},
  {...fixture,ARNITE_DRIVE_OAUTH_ENABLED:'true'},{...fixture,ARNITE_DRIVE_OAUTH_HOSTED_PROOF:'true'},{...fixture,VITE_ARNITE_DRIVE_OAUTH_UI:'true'},
  {...fixture,ARNITE_AVATAR_POOLER_CA:undefined},{...fixture,ARNITE_AVATAR_POOLER_HOST:'evil.invalid'},
  {...fixture,ARNITE_DRIVE_DB_URL:fixture.ARNITE_DRIVE_DB_URL.replace(':5432',':6543')},
  {...fixture,ARNITE_DRIVE_DB_URL:fixture.ARNITE_DRIVE_DB_URL.replace('arnite_drive_gateway','postgres')},
 ])assert.equal(await runHostedDriveCanary({env,now,open:()=>calls++,log:()=>{}}),false)
 assert.equal(calls,0)
 const config=hostedDriveCanaryConfig(fixture,now()).config
 assert.equal(config.options.ssl.rejectUnauthorized,true);assert.equal(config.options.ssl.servername,host)
 assert.equal(config.options.ssl.ca,fixture.ARNITE_AVATAR_POOLER_CA)
 assert.ok(driveGatewayConfig(fixture));assert.equal(fixture.ARNITE_DRIVE_OAUTH_ENABLED,undefined)
})
test('canary checks exact role, no role membership, grants and all synthetic denial paths; logs only generic result',async()=>{
 const m=mock();assert.equal(await runHostedDriveCanary({env:fixture,now,open:async()=>m.deps,log:m.log}),true)
 assert.deepEqual(m.calls,['status','start','lookup','consume','vault','close']);assert.match(m.logs[0],/PASS/)
 for(const change of [
  {identity:async()=>[{worker:'postgres'}]},
  {membership:async()=>[{memberships:1}]},
  {permission:async()=>[{permitted:true}]},
  {denyVaultRead:async()=>[]},
 ]){
  const r=mock();Object.assign(r.deps,change)
  assert.equal(await runHostedDriveCanary({env:fixture,now,open:async()=>r.deps,log:r.log}),false)
  assert.deepEqual(r.calls,['close']);assert.ok(!r.logs.join(' ').includes('credential sentinel'))
 }
 const r=mock();r.deps.gateway.start=async()=>{}
 assert.equal(await runHostedDriveCanary({env:fixture,now,open:async()=>r.deps,log:r.log}),false)
 assert.ok(!r.logs.join(' ').includes('credential sentinel'))
})
