import { ARNITE_ORIGIN } from '../browser-origin.mjs'

// All production settings are server-controlled. The Supabase gateway must
// still authenticate a well-shaped secret; syntax alone never proves validity.
const secretKey = /^sb_secret_[A-Za-z0-9_-]{20,256}$/u
const storeKey = /^(?:store_)?[A-Za-z0-9]{8,64}$/u
const normalizeStore = value => typeof value === 'string' && storeKey.test(value) ? value.replace(/^store_/u,'') : null

export function avatarRuntimeConfig(env, purpose) {
  if (!env || !['operation','cleanup'].includes(purpose) ||
      env.VERCEL !== '1' || env.VERCEL_ENV !== 'production' ||
      (env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== 'production')) return null
  if (purpose === 'operation' && (env.ARNITE_ACCOUNT_AVATARS !== 'true' || env.VITE_ARNITE_ACCOUNT_AVATARS !== 'true')) return null
  if (purpose === 'cleanup' && env.ARNITE_AVATAR_CLEANUP_ENABLED !== 'true') return null
  const key = env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY
  const storeId = env.ARNITE_AVATAR_BLOB_STORE_ID
  if (env.ARNITE_AVATAR_ORIGIN !== ARNITE_ORIGIN || typeof key !== 'string' || !secretKey.test(key) ||
      !normalizeStore(storeId) || normalizeStore(storeId) !== normalizeStore(env.BLOB_STORE_ID) ||
      env.BLOB_READ_WRITE_TOKEN || env.VERCEL_BLOB_API_URL || env.NEXT_PUBLIC_VERCEL_BLOB_API_URL) return null
  try {
    const url = new URL(env.VITE_SUPABASE_URL)
    if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/u.test(url.hostname) ||
        url.port || url.username || url.password || url.href !== url.origin + '/') return null
    return { origin: ARNITE_ORIGIN, url: url.href, key, storeId }
  } catch { return null }
}
