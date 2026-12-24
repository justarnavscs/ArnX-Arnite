// Rollout reference. Until dependencies are installed and hosted checks pass,
// api/avatar.mjs intentionally does not import or call this module.
import { createClient } from '@supabase/supabase-js'
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import sharp from 'sharp'
import { configuredBrowserOrigin } from '../../server/browser-origin.mjs'
import { validateRasterContainer, MAX_PIXELS } from '../../server/avatars/raster.mjs'
import { avatarHandler, avatarObjectKey, MAX_OUTPUT } from '../../server/avatars/handler.mjs'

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

export function providerFromEnv(env = process.env) {
  if (env.ARNITE_ACCOUNT_AVATARS !== 'true') return null
  try {
    const origin = configuredBrowserOrigin(env.ARNITE_AVATAR_ORIGIN || 'https://www.arnite.me', env)
    const url = new URL(env.VITE_SUPABASE_URL)
    const account = env.ARNITE_AVATAR_R2_ACCOUNT
    const bucket = env.ARNITE_AVATAR_R2_BUCKET
    if (!origin || url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/u.test(url.hostname) ||
        url.href !== url.origin + '/' || !env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY ||
        !/^[a-f0-9]{32}$/u.test(account || '') || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket || '') ||
        !env.ARNITE_AVATAR_R2_ACCESS_KEY_ID || !env.ARNITE_AVATAR_R2_SECRET_ACCESS_KEY) return null
    const backend = createClient(url.href, env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (resource, init) => fetch(resource, {
        ...init, redirect: 'error', signal: init?.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(ABORT_MS)]) : AbortSignal.timeout(ABORT_MS),
      }) },
    })
    const storage = new S3Client({
      region: 'auto', endpoint: 'https://' + account + '.r2.cloudflarestorage.com', forcePathStyle: true,
      credentials: { accessKeyId: env.ARNITE_AVATAR_R2_ACCESS_KEY_ID, secretAccessKey: env.ARNITE_AVATAR_R2_SECRET_ACCESS_KEY },
      maxAttempts: 1,
    })
    const send = command => storage.send(command, { abortSignal: AbortSignal.timeout(ABORT_MS) })
    async function rpc(name, payload) {
      const result = await backend.rpc(name, payload)
      if (result.error) throw result.error
      return result.data
    }
    async function cleanup(candidate) {
      const objects = await rpc('arnite_avatar_cleanup', { operation: 'list', candidate })
      for (const object of objects || []) {
        await send(new DeleteObjectCommand({ Bucket: bucket, Key: avatarObjectKey(object) }))
        await rpc('arnite_avatar_cleanup', { operation: 'ack', candidate: object })
      }
    }
    return {
      origin, cleanup,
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
      put: (key, image) => send(new PutObjectCommand({
        Bucket: bucket, Key: key, Body: image, ContentType: 'image/webp', CacheControl: 'private, no-store',
      })),
      read: async key => {
        const output = await send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        const chunks = []
        let size = 0
        try {
          if (output.ContentType !== 'image/webp' || !(output.ContentLength > 0 && output.ContentLength <= MAX_OUTPUT)) throw new Error('Invalid photo size')
          for await (const segment of output.Body) {
            size += segment.length
            if (size > MAX_OUTPUT) throw new Error('Invalid photo size')
            chunks.push(segment)
          }
          if (size !== output.ContentLength) throw new Error('Incomplete photo')
          return Buffer.concat(chunks, size)
        } finally { output.Body?.destroy?.() }
      },
    }
  } catch { return null }
}

export function configuredAvatarHandler(env = process.env) {
  return avatarHandler(providerFromEnv(env) || undefined)
}
