// Vercel private Blob rollout reference. Until dependencies are installed and hosted checks pass,
// api/avatar.mjs intentionally does not import or call this module.
import { createClient } from '@supabase/supabase-js'
import { put as blobPut, get as blobGet, del as blobDel } from '@vercel/blob'
import sharp from 'sharp'
import { configuredBrowserOrigin } from '../../server/browser-origin.mjs'
import { validateRasterContainer, MAX_PIXELS } from '../../server/avatars/raster.mjs'
import { avatarHandler, MAX_OUTPUT } from '../../server/avatars/handler.mjs'
import { runAvatarCleanup } from '../../server/avatars/cleanup.mjs'

const ABORT_MS = 4000
const rasterTypes = new Set(['jpeg', 'png', 'webp'])
const decode = { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true }

export async function encodeProfilePhoto(input, type) {
  const extension = type === 'jpeg' ? 'jpg' : type
  if (!rasterTypes.has(type) || validateRasterContainer(input,extension,'image/'+type) !== type) return null
  const metadata = await sharp(input, decode).metadata()
  if (metadata.format !== type || !metadata.width || !metadata.height ||
      metadata.width * metadata.height > decode.limitInputPixels || (metadata.pages || 1) !== 1 ||
      (metadata.delay?.length || 0) > 1 || metadata.loop != null) return null
  for (const quality of [78, 56, 36]) {
    const image = await sharp(input, decode).rotate().resize(256, 256, { fit: 'cover' })
      .webp({ quality, alphaQuality: quality, effort: 3 }).timeout({ seconds: 1 }).toBuffer()
    if (image.length <= MAX_OUTPUT) return image
  }
  return null
}

// Deliberately accept only DB-issued immutable keys and a pinned private store.
// Never accept a URL or provider credential from the browser.
const storageKey = /^avatars\/v1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/u
const normalizedStoreId = value => typeof value === 'string' && /^(?:store_)?[a-z0-9]{8,64}$/iu.test(value) ? value.replace(/^store_/u,'') : null

export function makePrivateAvatarStorage(storeId, sdk = { put: blobPut, get: blobGet, del: blobDel }) {
  if (!normalizedStoreId(storeId)) throw new TypeError('Invalid store')
  const expectedHost = normalizedStoreId(storeId).toLowerCase() + '.private.blob.vercel-storage.com'
  const scopedKey = key => {
    if (typeof key !== 'string' || !storageKey.test(key)) throw new TypeError('Invalid photo key')
    return key
  }
  const options = signal => ({ storeId, abortSignal: signal ? AbortSignal.any([signal,AbortSignal.timeout(ABORT_MS)]) : AbortSignal.timeout(ABORT_MS) })
  function matches(meta, key) {
    try {
      const url = new URL(meta?.url)
      return meta.pathname === key && url.protocol === 'https:' && url.host === expectedHost &&
        url.pathname === '/' + key && !url.username && !url.password && !url.search && !url.hash && meta.contentType === 'image/webp'
    } catch { return false }
  }
  return {
    put: async (key, image) => {
      scopedKey(key)
      if (!Buffer.isBuffer(image) || !(image.length > 0 && image.length <= MAX_OUTPUT)) throw new Error('Invalid photo size')
      const output = await sdk.put(key, image, {
        ...options(), access: 'private', contentType: 'image/webp', addRandomSuffix: false,
        allowOverwrite: false, multipart: false, cacheControlMaxAge: 60,
      })
      if (!matches(output,key)) throw new Error('Unexpected photo location')
    },
    read: async key => {
      scopedKey(key)
      const out = await sdk.get(key, { ...options(), access: 'private', useCache: false })
      if (!out) return null
      const stream = out.stream
      if (out.statusCode !== 200 || !matches(out.blob,key) || !Number.isSafeInteger(out.blob.size) ||
          !(out.blob.size > 0 && out.blob.size <= MAX_OUTPUT) || !stream) {
        await stream?.cancel().catch(() => {})
        throw new Error('Unexpected photo response')
      }
      const reader = stream.getReader()
      const chunks=[]
      let size=0
      try {
        for (;;) {
          const next = await reader.read()
          if (next.done) break
          if (!(next.value instanceof Uint8Array)) throw new Error('Invalid photo bytes')
          size += next.value.byteLength
          if (size > MAX_OUTPUT || size > out.blob.size) throw new Error('Invalid photo size')
          chunks.push(Buffer.from(next.value))
        }
        if (size !== out.blob.size) throw new Error('Incomplete photo')
        return Buffer.concat(chunks,size)
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    },
    remove: (key,signal) => sdk.del(scopedKey(key), options(signal)),
  }
}

function configuredProvider(env, purpose) {
  const flag = purpose === 'cleanup' ? 'ARNITE_AVATAR_CLEANUP_ENABLED' : 'ARNITE_ACCOUNT_AVATARS'
  if (env[flag] !== 'true' || env.VERCEL !== '1' || env.VERCEL_ENV !== 'production') return null
  try {
    const origin = configuredBrowserOrigin(env.ARNITE_AVATAR_ORIGIN || 'https://www.arnite.me', env)
    const url = new URL(env.VITE_SUPABASE_URL)
    // Hosted Vercel Functions obtain project OIDC from request context inside
    // the SDK call, not from a stored VERCEL_OIDC_TOKEN environment value.
    // Require production runtime, exact pinned store and no static/URL override.
    const storeId = env.ARNITE_AVATAR_BLOB_STORE_ID
    if (!origin || url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/u.test(url.hostname) ||
        url.href !== url.origin + '/' || !env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY ||
        !normalizedStoreId(storeId) || normalizedStoreId(storeId) !== normalizedStoreId(env.BLOB_STORE_ID) ||
        env.BLOB_READ_WRITE_TOKEN || env.VERCEL_BLOB_API_URL || env.NEXT_PUBLIC_VERCEL_BLOB_API_URL) return null
    const backend = createClient(url.href, env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (resource, init) => fetch(resource, {
        ...init, redirect: 'error', signal: init?.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(ABORT_MS)]) : AbortSignal.timeout(ABORT_MS),
      }) },
    })
    const storage = makePrivateAvatarStorage(storeId)
    async function rpc(name, payload, signal) {
      let query = backend.rpc(name, payload)
      if (signal) query = query.abortSignal(signal)
      const result = await query
      if (result.error) throw result.error
      return result.data
    }
    const cleanupIo = {
      claim: (operation,candidate,claim_ref,signal) => rpc('arnite_avatar_cleanup',{operation,candidate,claim_ref},signal),
      remove: storage.remove,
      acknowledge: (candidate,claim_ref,signal) => rpc('arnite_avatar_cleanup',{operation:'ack',candidate,claim_ref},signal),
    }
    if (purpose === 'cleanup') return { cleanupDaily: () => runAvatarCleanup(cleanupIo) }
    return {
      origin,
      cleanup: candidate => {
        if (typeof candidate !== 'string') throw new Error('Invalid cleanup key')
        return runAvatarCleanup(cleanupIo,{candidate})
      },
      identity: async token => {
        const [user, claims] = await Promise.all([backend.auth.getUser(token), backend.auth.getClaims(token)])
        const id = user.data?.user?.id
        const proof = claims.data?.claims
        if (user.error || claims.error || !id || proof?.sub !== id || proof?.role !== 'authenticated' ||
          proof?.is_anonymous === true || proof?.client_id != null) return null
        return { actor: id, session: proof.session_id }
      },
      operation: ({ actor, session }, operation, candidate = null) =>
        rpc('arnite_avatar_operation', { actor, browser_session: session, operation, candidate }),
      encode: encodeProfilePhoto,
      put: storage.put,
      read: storage.read,
    }
  } catch { return null }
}

export function providerFromEnv(env = process.env) {
  return configuredProvider(env,'operation')
}

export function cleanupProviderFromEnv(env = process.env) {
  return configuredProvider(env,'cleanup')
}

export function configuredAvatarHandler(env = process.env) {
  return avatarHandler(providerFromEnv(env) || undefined)
}
