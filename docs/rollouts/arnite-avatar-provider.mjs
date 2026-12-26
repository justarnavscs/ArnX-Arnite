// Private production Blob adapter. Route flags and environment pinning are
// checked before loading this module; credentials never reach a browser.
import { createClient } from '@supabase/supabase-js'
import { put as blobPut, get as blobGet, del as blobDel } from '@vercel/blob'
import sharp from 'sharp'
import postgres from 'postgres'
import { makeScopedAvatarLedger } from './arnite-avatar-scoped-ledger.mjs'
import { avatarRuntimeConfig } from '../../server/avatars/config.mjs'
import { validateRasterContainer, MAX_PIXELS } from '../../server/avatars/raster.mjs'
import { avatarHandler, avatarPilotReporter, MAX_OUTPUT, MAX_BLOB_OUTPUT } from '../../server/avatars/handler.mjs'
import { runAvatarCleanup } from '../../server/avatars/cleanup.mjs'
import { makePrivateDriveAvatarStorage } from '../../server/avatars/drive-storage.mjs'
import { makeDriveAvatarToken } from '../../server/avatars/drive-token.mjs'
import { makeDriveAvatarGateway, driveAvatarQueries } from '../../server/avatars/drive-gateway.mjs'

const ABORT_MS = 4000
const rasterTypes = new Set(['jpeg', 'png', 'webp'])
const decode = { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true }

export async function encodeProfilePhoto(input, type, outputLimit=MAX_OUTPUT) {
  if(![MAX_OUTPUT,MAX_BLOB_OUTPUT].includes(outputLimit))return null
  const extension = type === 'jpeg' ? 'jpg' : type
  if (!rasterTypes.has(type) || validateRasterContainer(input,extension,'image/'+type) !== type) return null
  const metadata = await sharp(input, decode).metadata()
  if (metadata.format !== type || !metadata.width || !metadata.height ||
      metadata.width * metadata.height > decode.limitInputPixels || (metadata.pages || 1) !== 1 ||
      (metadata.delay?.length || 0) > 1 || metadata.loop != null) return null
  const size=outputLimit===MAX_BLOB_OUTPUT?Math.min(256,metadata.width,metadata.height):256
  for (const quality of [78, 56, 36]) {
    const image = await sharp(input, decode).rotate().resize(size, size, { fit: 'cover', ...(outputLimit===MAX_BLOB_OUTPUT?{withoutEnlargement:true}:{}) })
      .webp({ quality, alphaQuality: quality, effort: 3 }).timeout({ seconds: 1 }).toBuffer()
    if (image.length <= outputLimit) return image
  }
  return null
}

// Deliberately accept only DB-issued immutable keys and a pinned private store.
// Never accept a URL or provider credential from the browser.
const storageKey = /^avatars\/v1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/u
const normalizedStoreId = value => typeof value === 'string' && /^(?:store_)?[a-z0-9]{8,64}$/iu.test(value) ? value.replace(/^store_/u,'') : null

export function makePrivateAvatarStorage(storeId, sdk = { put: blobPut, get: blobGet, del: blobDel }, outputLimit=MAX_OUTPUT) {
  if (![MAX_OUTPUT,MAX_BLOB_OUTPUT].includes(outputLimit)||!normalizedStoreId(storeId)) throw new TypeError('Invalid store')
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
      if (!Buffer.isBuffer(image) || !(image.length > 0 && image.length <= outputLimit)) throw new Error('Invalid photo size')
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
          !(out.blob.size > 0 && out.blob.size <= outputLimit) || !stream) {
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
          if (size > outputLimit || size > out.blob.size) throw new Error('Invalid photo size')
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

// The pool is lazy and bounded to one connection per function instance. No
// direct database session is opened before validated auth or authorized cron.
const workerPools = new WeakMap()
const permittedSql = new Set([
  'select public.arnite_avatar_operation($1::uuid,$2::uuid,$3::text,$4::uuid) as obj',
  'select public.arnite_avatar_cleanup($1::text,$2::uuid,$3::uuid) as obj'
])
export function makeScopedPostgresQuery(worker, driver = postgres, mode='blob') {
  if(!['blob','drive'].includes(mode))throw new TypeError('Invalid worker mode')
  const allowed=mode==='drive'?driveAvatarQueries:permittedSql
  const sql = driver({
    host:worker.host,port:worker.port,database:worker.database,username:worker.user,password:worker.password,
    ssl:worker.ssl,prepare:false,fetch_types:false,max:1,
    connect_timeout:3,queue_timeout:4,idle_timeout:5,max_lifetime:60,
    query_timeout:4,cancel_timeout:1,debug:false,onnotice:()=>{},
    connection:{application_name:worker.application_name,statement_timeout:'3500'},
  })
  return async (text,values,signal) => {
    if (!allowed.has(text) || !Array.isArray(values) || signal?.aborted) throw new Error('Invalid worker query')
    const pending=sql.unsafe(text,values)
    const abort=()=>{try{Promise.resolve(pending.cancel()).catch(()=>{})}catch{/* query deadline still applies */}}
    signal?.addEventListener('abort',abort,{once:true})
    try {
      if (signal?.aborted) { abort(); throw new Error('Worker query aborted') }
      const rows=await pending
      if (signal?.aborted) throw new Error('Worker query aborted')
      return {rows:Array.from(rows)}
    } finally { signal?.removeEventListener('abort',abort) }
  }
}
function configuredProvider(env, purpose) {
  const config = avatarRuntimeConfig(env,purpose)
  if (!config) return null
  try {
    const { origin, url, key, storeId, worker, stageActor, mode, drive, legacyBlob, blobCapacityV3 } = config
    const backend = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (resource, init) => fetch(resource, {
        ...init, redirect: 'error', signal: init?.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(ABORT_MS)]) : AbortSignal.timeout(ABORT_MS),
      }) },
    })
    // No database credentials enter the Supabase/Auth client. Rotation is by
    // deployment; if environment values unexpectedly change, fail closed.
    let pooled=workerPools.get(env)
    if(pooled && (JSON.stringify(pooled.worker)!==JSON.stringify(worker)||pooled.mode!==mode)) return null
    if(!pooled) {
      pooled={worker,mode,query:makeScopedPostgresQuery(worker,postgres,mode)}
      workerPools.set(env,pooled)
    }
    const outputLimit=blobCapacityV3?MAX_BLOB_OUTPUT:MAX_OUTPUT
    let storage,ledgerQuery=pooled.query
    if(mode==='drive'){
      const gateway=makeDriveAvatarGateway(pooled.query,drive)
      const obtain=makeDriveAvatarToken({readVault:gateway.readVault,key:drive.key,keyVersion:drive.keyVersion,
        expectedOwner:drive.owner,expectedSubject:drive.subject,clientId:drive.clientId,clientSecret:drive.clientSecret})
      const legacy=legacyBlob?makePrivateAvatarStorage(storeId):null
      storage=makePrivateDriveAvatarStorage({rootId:drive.rootId,folderId:drive.folderId,getAccessToken:obtain,
        mapping:gateway.mapping,legacyRead:legacy?.read,legacyRemove:legacy?.remove})
      ledgerQuery=gateway.ledgerQuery
    }else storage=makePrivateAvatarStorage(storeId,undefined,outputLimit)
    const report=avatarPilotReporter(stageActor)
    const ledger=makeScopedAvatarLedger({auth:backend.auth,query:ledgerQuery,report})
    const cleanupIo = {
      claim: ledger.cleanup,
      remove: storage.remove,
      acknowledge: (candidate,claim_ref,signal) => ledger.cleanup('ack',candidate,claim_ref,signal),
    }
    if (purpose === 'cleanup') return { cleanupDaily: () => runAvatarCleanup(cleanupIo) }
    return {
      origin,
      report,
      cleanup: candidate => {
        if (typeof candidate !== 'string') throw new Error('Invalid cleanup key')
        return runAvatarCleanup(cleanupIo,{candidate})
      },
      identity:async token=>{
        const principal=await ledger.identity(token)
        return !stageActor || principal?.actor===stageActor ? principal : null
      },
      operation: ledger.operation,
      outputLimit,
      encode: (input,type)=>encodeProfilePhoto(input,type,outputLimit),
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
