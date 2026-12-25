import { ARNITE_ORIGIN } from '../browser-origin.mjs'
import { scopedWorkerConfig } from '../../docs/rollouts/arnite-avatar-scoped-ledger.mjs'

const publishableKey = /^sb_publishable_[A-Za-z0-9_-]{20,256}$/u
const storeKey = /^(?:store_)?[A-Za-z0-9]{8,64}$/u
const normalizeStore = value => typeof value === 'string' && storeKey.test(value) ? value.replace(/^store_/u,'') : null

export function avatarRuntimeConfig(env, purpose) {
  if (!env || !['operation','cleanup'].includes(purpose)) return null
  const worker = scopedWorkerConfig(env)
  if (!worker) return null
  if (purpose === 'operation' && (env.ARNITE_ACCOUNT_AVATARS !== 'true' || env.VITE_ARNITE_ACCOUNT_AVATARS !== 'true')) return null
  if (purpose === 'cleanup' && env.ARNITE_AVATAR_CLEANUP_ENABLED !== 'true') return null
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
  const storeId = env.ARNITE_AVATAR_BLOB_STORE_ID
  if (env.ARNITE_AVATAR_ORIGIN !== ARNITE_ORIGIN || typeof key !== 'string' || !publishableKey.test(key) ||
      !normalizeStore(storeId) || normalizeStore(storeId) !== normalizeStore(env.BLOB_STORE_ID) ||
      env.BLOB_READ_WRITE_TOKEN || env.VERCEL_BLOB_API_URL || env.NEXT_PUBLIC_VERCEL_BLOB_API_URL) return null
  return { origin: ARNITE_ORIGIN, url: new URL(env.VITE_SUPABASE_URL).href, key, storeId, worker }
}
