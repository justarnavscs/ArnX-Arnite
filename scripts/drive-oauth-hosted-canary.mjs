// Build-only scoped database proof. Does not contact Google or touch real user state.
import {randomBytes,randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {driveGatewayConfig,makeGateway} from '../server/drive-oauth-config.mjs'
const sha=/^[a-f0-9]{40}$/u,utc=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u
const disabled=x=>x===undefined||x===''||x==='false'
const ensure=ok=>{if(!ok)throw Error('Canary assertion failed')}
const signatures=[
 'arnite_private.drive_gateway_start(uuid,uuid,bigint,text,text,text)',
 'arnite_private.drive_callback_lookup(text,text)',
 'arnite_private.drive_callback_consume(text,text,text,uuid,uuid,uuid)',
 'arnite_private.drive_callback_vault_insert(text,text,uuid,uuid,uuid,text,integer,text)',
 'arnite_private.drive_gateway_status(uuid,uuid,bigint)',
]
export function hostedDriveCanaryConfig(env,now){
 if(disabled(env.ARNITE_DRIVE_OAUTH_HOSTED_CANARY))return null
 const until=env.ARNITE_DRIVE_OAUTH_HOSTED_CANARY_UNTIL,commit=env.ARNITE_DRIVE_OAUTH_HOSTED_CANARY_COMMIT
 const expires=utc.test(until??'')?Date.parse(until):NaN
 ensure(env.ARNITE_DRIVE_OAUTH_HOSTED_CANARY==='true'&&env.VERCEL==='1'&&env.VERCEL_ENV==='production'&&
  (!env.VERCEL_TARGET_ENV||env.VERCEL_TARGET_ENV==='production')&&
  ['ARNITE_DRIVE_OAUTH_ENABLED','ARNITE_DRIVE_OAUTH_HOSTED_PROOF','VITE_ARNITE_DRIVE_OAUTH_UI'].every(k=>disabled(env[k]))&&
  sha.test(commit??'')&&commit===env.VERCEL_GIT_COMMIT_SHA&&Number.isSafeInteger(now)&&Number.isFinite(expires)&&expires>now&&expires-now<=20*60*1000)
 const config=driveGatewayConfig(env);ensure(config)
 return {config,expires}
}
async function openReal(config){
 const {default:postgres}=await import('postgres'),sql=postgres(config.url,config.options)
 const gateway=makeGateway(sql)
 return {
  identity:()=>sql`select current_user::text as worker,session_user::text as session_role,rolcanlogin,rolsuper,rolcreaterole,rolcreatedb,rolinherit,rolreplication,rolbypassrls from pg_catalog.pg_roles where rolname=current_user`,
  membership:()=>sql`select count(*)::int as memberships from pg_catalog.pg_auth_members where member=(select oid from pg_catalog.pg_roles where rolname=current_user)`,
  permission:signature=>sql`select pg_catalog.has_function_privilege(current_user,${signature},'EXECUTE') as permitted`,
  denyAuthRead:()=>sql`select 1 from auth.users where false`,denyProfileRead:()=>sql`select 1 from public.arnite_profiles where false`,
  denyConfigRead:()=>sql`select 1 from arnite_private.coowner_config where false`,
  denyStateRead:()=>sql`select 1 from arnite_private.drive_oauth_state where false`,
  denyVaultRead:()=>sql`select 1 from arnite_private.drive_oauth_vault where false`,
  gateway,close:()=>sql.end({timeout:1}),
 }
}
async function denied(fn){try{await fn()}catch(e){ensure(e?.code==='42501');return}throw Error('Canary denial missing')}
export async function runHostedDriveCanary({env=process.env,now=Date.now,open=openReal,log=console.log}={}){
 let gate
 try{gate=hostedDriveCanaryConfig(env,now())}catch{log('Drive hosted canary: invalid gate');return false}
 if(!gate)return true
 let deps,passed=false,clean=true,phase='connect'
 const deadline=()=>ensure(now()<gate.expires)
 const random=()=>randomBytes(32).toString('base64url')
 try{
  deps=await open(gate.config)
  deadline()
  const rows=await deps.identity(),r=rows[0]
  ensure(rows.length===1&&r.worker==='arnite_drive_gateway'&&r.session_role==='arnite_drive_gateway'&&r.rolcanlogin===true&&
    [r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,r.rolreplication,r.rolbypassrls].every(x=>x===false))
  phase='privileges'
  const memberships=await deps.membership();ensure(memberships.length===1&&memberships[0].memberships===0)
  for(const signature of signatures){deadline();const proof=await deps.permission(signature);ensure(proof.length===1&&proof[0].permitted===true)}
  for(const signature of ['arnite_private.drive_original_owner()','arnite_private.drive_state_insert(text,text,text)','arnite_private.drive_callback_check(arnite_private.drive_oauth_state)']){
   deadline();const proof=await deps.permission(signature);ensure(proof.length===1&&proof[0].permitted===false)
  }
  for(const check of [deps.denyAuthRead,deps.denyProfileRead,deps.denyConfigRead,deps.denyStateRead,deps.denyVaultRead]){deadline();await denied(check)}
  phase='synthetic-denials'
  const input={owner:randomUUID(),session:randomUUID(),factor:randomUUID(),proofAt:Math.floor(now()/1000),
    digest:random(),browser:random(),receipt:random(),subject:'synthetic-subject',keyVersion:1,ciphertext:'A'.repeat(16)+'.'+'B'.repeat(22)+'.test'}
  // These random owner/session and digests never identify real accounts or state.
  // All commands must be rejected before writes; no provider call or actual consent.
  for(const op of ['status','start','lookup','consume','vault']){deadline();await denied(()=>deps.gateway[op](input))}
  deadline();passed=true
 }catch{log('Drive hosted canary: failed phase '+phase)}
 finally{try{if(deps)await deps.close()}catch{clean=false;log('Drive hosted canary: connection close failed')}}
 if(passed&&clean)log('Drive hosted canary: PASS verified TLS, exact gateway role, scoped grants and synthetic denials (no Google consent)')
 return passed&&clean
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(!(await runHostedDriveCanary()))process.exitCode=1
}
