import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { avatarRuntimeConfig } from '../server/avatars/config.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const sha = /^[0-9a-f]{40}$/u
const isoUtc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u
const workerRole = 'arnite_avatar_worker'
const configuredFlags = ['ARNITE_ACCOUNT_AVATARS','VITE_ARNITE_ACCOUNT_AVATARS','ARNITE_AVATAR_CLEANUP_ENABLED','ARNITE_AVATAR_SCOPED_WORKER','ARNITE_AVATAR_BLOB_CAPACITY_V3']
const operationSql = 'select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj'
const cleanupSql = 'select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj'

function ensure(ok) { if (!ok) throw new Error('Canary assertion failed') }
function disabled(value) { return value === undefined || value === '' || value === 'false' }

export function hostedAvatarCanaryConfig(env, now) {
  if (disabled(env.ARNITE_AVATAR_HOSTED_CANARY)) return null
  const until=env.ARNITE_AVATAR_HOSTED_CANARY_UNTIL, commit=env.ARNITE_AVATAR_HOSTED_CANARY_COMMIT
  const id=env.ARNITE_AVATAR_HOSTED_CANARY_OBJECT
  const expires=isoUtc.test(until??'') ? Date.parse(until) : NaN
  ensure(env.ARNITE_AVATAR_HOSTED_CANARY==='true' && env.VERCEL==='1' && env.VERCEL_ENV==='production' &&
    (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV==='production') &&
    configuredFlags.every(key=>disabled(env[key])) && sha.test(commit??'') && commit===env.VERCEL_GIT_COMMIT_SHA &&
    uuid.test(id??'') && Number.isSafeInteger(now) && Number.isFinite(expires) && expires>now && expires-now<=20*60*1000 &&
    typeof env.VERCEL_OIDC_TOKEN==='string' && env.VERCEL_OIDC_TOKEN.length>20)
  // Explicit build-only test mode. The live process environment and all
  // runtime gates remain untouched; reuse the exact production config checks.
  const config=avatarRuntimeConfig({...env,ARNITE_AVATAR_SCOPED_WORKER:'true',
    ARNITE_ACCOUNT_AVATARS:'true',VITE_ARNITE_ACCOUNT_AVATARS:'true',ARNITE_AVATAR_BLOB_CAPACITY_V3:'true'},'operation')
  ensure(config)
  return {config,id,expires}
}

async function openRealDependencies(config) {
  const [{default:postgres},{default:sharp},sdk] = await Promise.all([
    import('postgres'), import('sharp'), import('../docs/rollouts/arnite-avatar-provider.mjs')
  ])
  let sql
  // Use the exact tested avatar driver's TLS and bounded connection options.
  const query=sdk.makeScopedPostgresQuery(config.worker, options=>{ sql=postgres(options); return sql })
  if (!sql) throw new Error('Missing canary driver')
  const storage=sdk.makePrivateAvatarStorage(config.storeId,undefined,500_000)
  const host=config.storeId.replace(/^store_/u,'').toLowerCase()+'.private.blob.vercel-storage.com'
  return {
    identity:()=>sql.unsafe('select current_user::text as worker',[]),
    denyAuthRead:()=>sql.unsafe('select 1 from auth.users where false',[]),
    denyProfileRead:()=>sql.unsafe('select 1 from public.arnite_profiles where false',[]),
    denyLedgerRead:()=>sql.unsafe('select 1 from arnite_private.avatar_files where false',[]),
    query,
    encode:async()=>{
      const input=await sharp({create:{width:2,height:2,channels:3,background:'#315578'}}).png().toBuffer()
      return sdk.encodeProfilePhoto(input,'png',500_000)
    },
    storage,
    anonymousDenied:async key=>{
      const response=await fetch('https://'+host+'/'+key,{
        credentials:'omit',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(4000),
      })
      try { return response.status===401 || response.status===403 } finally { await response.body?.cancel().catch(()=>{}) }
    },
    close:()=>sql.end({timeout:1}),
  }
}

async function denied(fn) {
  try { await fn() } catch(error) { ensure(error?.code==='42501'); return }
  throw new Error('Canary denial did not occur')
}

export async function runHostedAvatarCanary({env=process.env,now=Date.now,open=openRealDependencies,log=console.log}={}) {
  let gate
  try { gate=hostedAvatarCanaryConfig(env,now()) } catch { log('Avatar hosted canary: invalid build gate'); return false }
  if (!gate) return true
  const key='avatars/v1/'+gate.id+'.webp'
  let deps, attempted=false, passed=false, clean=true, phase='connect'
  try {
    deps=await open(gate.config)
    ensure(now()<gate.expires)
    const identity=await deps.identity()
    ensure(identity.length===1 && identity[0].worker===workerRole)
    phase='authorization'
    for(const check of [deps.denyAuthRead,deps.denyProfileRead,deps.denyLedgerRead]) await denied(check)
    await denied(()=>deps.query(operationSql,[randomUUID(),randomUUID(),'read',null]))
    // Never call daily claiming or inspect/modify an existing object's data.
    // This UUID is newly reserved for this canary and has never been in the ledger.
    const lease=randomUUID()
    for(const operation of ['claim','ack']) {
      const result=await deps.query(cleanupSql,[operation,gate.id,lease])
      ensure(Array.isArray(result.rows) && result.rows.length===0)
    }
    phase='sharp'
    const image=await deps.encode()
    ensure(Buffer.isBuffer(image) && image.length>0 && image.length<=500_000)
    phase='private-blob'
    ensure(now()<gate.expires)
    // Put may time out after a successful write. Always attempt cleanup of
    // this exact synthetic key once the attempt starts.
    ensure(await deps.storage.read(key)===null)
    attempted=true
    await deps.storage.put(key,image)
    const read=await deps.storage.read(key)
    ensure(Buffer.isBuffer(read) && image.equals(read))
    ensure(await deps.anonymousDenied(key))
    passed=true
  } catch { log('Avatar hosted canary: failed phase '+phase) }
  finally {
    if(attempted) {
      try {
        await deps.storage.remove(key)
        ensure(await deps.storage.read(key)===null)
      } catch { clean=false; log('Avatar hosted canary: synthetic cleanup needs review '+gate.id) }
    }
    try { if(deps) await deps.close() } catch { clean=false; log('Avatar hosted canary: connection close failed') }
  }
  if(passed && clean) log('Avatar hosted canary: PASS TLS role, denials, Sharp, private Blob and cleanup')
  return passed && clean
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(!(await runHostedAvatarCanary())) process.exitCode=1
}
