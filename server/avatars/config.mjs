import { ARNITE_ORIGIN } from '../browser-origin.mjs'
import { scopedWorkerConfig } from '../../docs/rollouts/arnite-avatar-scoped-ledger.mjs'
import { driveAvatarRuntimeConfig } from './drive-config.mjs'

const publishableKey = /^sb_publishable_[A-Za-z0-9_-]{20,256}$/u
const storeKey = /^(?:store_)?[A-Za-z0-9]{8,64}$/u
const normalizeStore = value => typeof value === 'string' && storeKey.test(value) ? value.replace(/^store_/u,'') : null

const stageUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const stageUtc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u
const absent = value => value === undefined || value === ''

export function avatarRuntimeConfig(env, purpose, now = Date.now()) {
  if (!env || !['operation','cleanup'].includes(purpose)) return null
  const mode=env.ARNITE_AVATAR_STORAGE_PROVIDER??'blob'
  if(!['blob','drive'].includes(mode))return null
  const drive=mode==='drive'?driveAvatarRuntimeConfig(env):null
  const worker=mode==='drive'?drive?.worker:scopedWorkerConfig(env)
  if(!worker)return null
  // An explicit Drive selection can never fall through to Blob writes.
  if(mode==='blob'&&env.ARNITE_DRIVE_AVATAR_PRIMARY==='true')return null
  const blobCapacityV3=mode==='blob'&&env.ARNITE_AVATAR_BLOB_CAPACITY_V3==='true'
  let stageActor = null
  if (purpose === 'operation') {
    if (env.ARNITE_ACCOUNT_AVATARS !== 'true') return null
    const actor = env.ARNITE_AVATAR_STAGE_ACCOUNT_ID, until = env.ARNITE_AVATAR_STAGE_UNTIL
    const pilot=env.VITE_ARNITE_AVATAR_OWNER_PILOT, pilotUntil=env.VITE_ARNITE_AVATAR_OWNER_PILOT_UNTIL
    const pilotSpecified=(!absent(pilot) && pilot!=='false') || !absent(pilotUntil)
    if (!absent(actor) || !absent(until)) {
      if (pilotSpecified && (pilot!=='true' || pilotUntil!==until)) return null
      const expires = typeof until === 'string' && stageUtc.test(until) ? Date.parse(until) : NaN
      if (typeof actor !== 'string' || !stageUuid.test(actor) ||
          (!absent(env.VITE_ARNITE_ACCOUNT_AVATARS) && env.VITE_ARNITE_ACCOUNT_AVATARS !== 'false') ||
          !Number.isSafeInteger(now) || !Number.isFinite(expires) || expires<=now || expires-now>20*60*1000) return null
      stageActor = actor
    } else if (pilotSpecified || env.VITE_ARNITE_ACCOUNT_AVATARS !== 'true' || (mode==='blob'&&!blobCapacityV3)) return null
  }
  if (purpose === 'cleanup' && env.ARNITE_AVATAR_CLEANUP_ENABLED !== 'true') return null
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
  const storeId = env.ARNITE_AVATAR_BLOB_STORE_ID
  if (env.ARNITE_AVATAR_ORIGIN !== ARNITE_ORIGIN || typeof key !== 'string' || !publishableKey.test(key) ||
      !normalizeStore(storeId) || normalizeStore(storeId) !== normalizeStore(env.BLOB_STORE_ID) ||
      env.BLOB_READ_WRITE_TOKEN || env.VERCEL_BLOB_API_URL || env.NEXT_PUBLIC_VERCEL_BLOB_API_URL) return null
  return { origin: ARNITE_ORIGIN, url: new URL(env.VITE_SUPABASE_URL).href, key, storeId, worker, stageActor, mode, drive, blobCapacityV3,
    legacyBlob:mode==='drive'&&env.ARNITE_DRIVE_AVATAR_LEGACY_BLOB==='true' }
}
