import { isWebsiteJsonRequest } from '../browser-origin.mjs'
import { validateRasterContainer, validateWebpOutput } from './raster.mjs'

const diagnosticEvents = new Set([
  'provider-unavailable','origin-denied','token-missing','input-invalid','identity-denied',
  'auth-user-refused','auth-user-invalid','auth-user-error','auth-claims-refused','auth-claims-invalid','auth-claims-error',
  'ledger-denied','ledger-timeout','ledger-connection','ledger-error','ledger-shape',
  'identity-error','read-error','remove-error','replace-error',
])
export function avatarPilotReporter(stageActor,log=console.warn) {
  return category=>{
    if(stageActor && diagnosticEvents.has(category)) log('Avatar pilot: '+category)
  }
}

export const MAX_SOURCE = 1_000_000
export const MAX_OUTPUT = 50_000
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

function approvedWebp(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length >= 20 && bytes.length <= MAX_OUTPUT &&
    bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' &&
    bytes.readUInt32LE(4) === bytes.length - 8 && validateWebpOutput(bytes)
}

function isUuid(value) { return typeof value === 'string' && uuid.test(value) }

export function avatarHandler({ origin, identity, operation, encode, put, read, cleanup, report = () => {} } = {}) {
  const active = Boolean(origin && identity && operation && encode && put && read && cleanup)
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
        return approvedWebp(image)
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
      let image
      try {
        const format = validateRasterContainer(input.input, input.extension, input.mime)
        image = format ? await encode(input.input, format) : null
      } catch { image = null }
      if (!approvedWebp(image)) {
        await operation(principal, 'cancel', reserved)
        return reply(422, { error: 'This photo could not be processed. Try a still JPEG, PNG or WebP.' })
      }
      await put(key, image)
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
      if (error?.code === 'PT429') return reply(429, { error: 'Too many photo changes. Please try again later.' })
      if (error?.code === '42501') return reply(403, { error: 'Your session or account permission has changed.' })
      if (error?.code === 'PT409') return reply(409, { error: 'Photo changed in another tab. Reload before retrying.' })
      return reply(503, { error: 'We could not confirm your photo. Reload before retrying.' })
    }
  }
}
