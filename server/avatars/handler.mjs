import { isWebsiteJsonRequest } from '../browser-origin.mjs'
import { validateRasterContainer, validateWebpOutput } from './raster.mjs'

const diagnosticEvents = new Set([
  'provider-unavailable','origin-denied','token-missing','input-invalid','identity-denied',
  'auth-user-refused','auth-user-invalid','auth-user-error','auth-claims-refused','auth-claims-invalid','auth-claims-error',
  'ledger-denied','ledger-timeout','ledger-connection','ledger-error','ledger-shape','ledger-rate-limited','ledger-conflict',
  'identity-error','read-error','remove-error','replace-error','replace-processing-rejected','replace-storage-error',
])
export function avatarPilotReporter(stageActor,log=console.warn) {
  return category=>{
    if(stageActor && diagnosticEvents.has(category)) log('Avatar pilot: '+category)
  }
}

export const MAX_SOURCE = 1_000_000
export const MAX_OUTPUT = 50_000 // Legacy/Drive mode remains pinned.
export const MAX_BLOB_OUTPUT = 500_000
const MAX_JSON = 1_334_000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const allowed = new Set(['read', 'replace', 'remove'])

export function parseInput(req) {
  try {
    if (Number(req.headers['content-length'] || 0) > MAX_JSON || !req.body) return null
    const text = typeof req.body === 'string' ? req.body : JSON.stringify(req.body)
    if (Buffer.byteLength(text) > MAX_JSON) return null
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data) || !allowed.has(data.action)) return null
    // Identity, filename, bucket and destination are never supplied by the browser.
    if (data.action !== 'replace') return Object.keys(data).length === 1 ? { action: data.action } : null
    if (Object.keys(data).length !== 4 || !['jpg','jpeg','png','webp'].includes(data.extension) ||
        !['image/jpeg','image/png','image/webp'].includes(data.mime) || typeof data.image !== 'string' ||
        data.image.length > 1_333_336 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data.image)) return null
    const input = Buffer.from(data.image, 'base64')
    if (!input.length || input.length > MAX_SOURCE || input.toString('base64') !== data.image) return null
    return { action: data.action, input, extension: data.extension, mime: data.mime }
  } catch { return null }
}

export function avatarObjectKey(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new TypeError('Invalid file reference')
  return 'avatars/v1/' + id + '.webp'
}

function approvedWebp(bytes, outputLimit) {
  return Buffer.isBuffer(bytes) && bytes.length >= 20 && bytes.length <= outputLimit &&
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' &&
    bytes.readUInt32LE(4) === bytes.length - 8 && validateWebpOutput(bytes,outputLimit)
}

function isUuid(value) { return typeof value === 'string' && uuid.test(value) }


function avatarLimit(error) {
  // Only exact static ledger reasons are exposed; SQL/provider error text never
  // crosses the browser boundary. Older DB deployments remain compatible.
  const reason = error?.message
  if (reason === 'Photo upload burst limit') return { reason:'upload-burst', seconds:120, error:'Several uploads were attempted recently. Wait up to two minutes.' }
  if (reason === 'Photo removal burst limit') return { reason:'remove-burst', seconds:60, error:'Several removals were attempted recently. Wait up to one minute.' }
  if (reason === 'Photo account daily upload limit' || reason === 'Photo site daily upload limit') {
    const now = new Date()
    const seconds = Math.max(1,Math.ceil((Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+1)-now.getTime())/1000))
    return reason === 'Photo account daily upload limit'
      ? { reason:'account-daily',seconds,error:'Daily account upload limit reached. Uploads reset at midnight UTC; removal remains available.' }
      : { reason:'site-daily',seconds,error:'Daily site upload limit reached. Uploads reset at midnight UTC; removal remains available.' }
  }
  if(reason === 'Photo capacity reached') return { reason:'capacity',seconds:null,error:'Photo storage capacity is full. Try after cleanup.' }
  return { reason:'unknown',seconds:null,error:'Too many photo changes. Please try again later.' }
}

export function avatarHandler({ origin, identity, operation, encode, put, read, cleanup, outputLimit=MAX_OUTPUT, report = () => {} } = {}) {
  const active = Boolean(origin && identity && operation && encode && put && read && cleanup && [MAX_OUTPUT,MAX_BLOB_OUTPUT].includes(outputLimit))
  return async function avatarRoute(req, res) {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Robots-Tag', 'noindex')
    const reply = (code, data) => res.status(code).json(data)
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return reply(405, { error: 'Method not allowed.' })
    }
    if (!active) return reply(503, { error: 'Profile photos are not enabled.' })
    if (!isWebsiteJsonRequest(req.headers, origin)) { report('origin-denied'); return reply(403, { error: 'Request must come from this site.' }) }
    const token = /^Bearer ([A-Za-z0-9_.-]{1,6000})$/u.exec(req.headers.authorization || '')?.[1]
    if (!token) { report('token-missing'); return reply(401, { error: 'Sign in again to continue.' }) }
    const input = parseInput(req)
    if (!input) { report('input-invalid'); return reply(400, { error: 'Choose a JPEG, PNG or WebP photo no larger than 1 MB.' }) }

    let principal
    let reserved
    let committing = false
    let phase = 'identity-error'
    const bestEffort = async (candidate) => {
      if (!isUuid(candidate)) return
      try { await cleanup(candidate) } catch { /* The durable ledger retains eligible objects. */ }
    }
    try {
      principal = await identity(token)
      if (!isUuid(principal?.actor) || !isUuid(principal?.session)) {
        report('identity-denied')
        return reply(401, { error: 'Sign in again to continue.' })
      }
      if (input.action === 'read') {
        phase = 'read-error'
        const result = await operation(principal, 'read')
        if (result.object === null) return reply(200, result.temporarilyUnavailable === true && result.photoPresent === true
          ? { image: null, photoPresent: true, temporarilyUnavailable: true }
          : { image: null })
        let image
        try { image = await read(avatarObjectKey(result.object)) }
        catch { image = null }
        // Recheck account/session and immutable object pointer after object delivery.
        // A removed/replaced/blocked account must not receive stale bytes.
        const current = await operation(principal, 'read_check')
        if (current.object !== result.object) return reply(409, { error: 'Photo changed in another tab. Reload before retrying.' })
        return approvedWebp(image,outputLimit)
          ? reply(200, { image: image.toString('base64') })
          : reply(200, { image: null, photoPresent: true, temporarilyUnavailable: true })
      }
      if (input.action === 'remove') {
        phase = 'remove-error'
        const result = await operation(principal, 'remove')
        await bestEffort(result.previous)
        return reply(200, { image: null })
      }

      phase = 'replace-error'
      const ticket = await operation(principal, 'start')
      reserved = ticket.object
      const key = avatarObjectKey(reserved)
      // Never accept a 500 KB write if the authoritative v3 migration has not reserved it.
      if(outputLimit===MAX_BLOB_OUTPUT && ticket.reservedBytes!==MAX_BLOB_OUTPUT) throw new Error('Photo reservation unavailable')
      let image
      try {
        const format = validateRasterContainer(input.input, input.extension, input.mime)
        image = format ? await encode(input.input, format) : null
      } catch { image = null }
      if (!approvedWebp(image,outputLimit)) {
        report('replace-processing-rejected')
        await operation(principal, 'cancel', reserved)
        return reply(422, { error: 'This photo could not be processed. Export a still JPEG, PNG or WebP no larger than 1 MB and try again.' })
      }
      phase = 'replace-storage-error'
      await put(key, image)
      phase = 'replace-error'
      // Do not cancel a potentially committed photo if the response is lost.
      committing = true
      const result = await operation(principal, 'finish', reserved)
      await bestEffort(result.previous)
      const current = await operation(principal, 'read_check')
      if (current.object !== reserved) return reply(409, { error: 'Photo changed in another tab. Reload before retrying.' })
      return reply(200, { image: image.toString('base64') })
    } catch (error) {
      report(phase)
      if (!committing && isUuid(reserved)) {
        try { await operation(principal, 'cancel', reserved) } catch { /* Pending objects expire. */ }
      }
      if (error?.code === 'PT429') {
        const limit = avatarLimit(error)
        if (limit.seconds !== null) res.setHeader('Retry-After', String(limit.seconds))
        return reply(429, { error: limit.error, reason: limit.reason })
      }
      if (error?.code === '42501') return reply(403, { error: 'Your session or account permission has changed.' })
      if (error?.code === 'PT409') return reply(409, { error: 'Photo changed in another tab. Reload before retrying.' })
      return reply(503, { error: 'We could not confirm your photo. Reload before retrying.' })
    }
  }
}
