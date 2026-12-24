import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { avatarObjectKey } from './handler.mjs'

export const DAILY_CLEANUP_LIMIT = 60
const MAX_WORKERS = 4
const DAILY_DEADLINE_MS = 110_000
const TARGET_DEADLINE_MS = 12_000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

async function bounded(action, signal) {
  if (signal.aborted) throw new Error('Cleanup deadline reached')
  let stop
  try {
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise((_, reject) => {
        stop = () => reject(new Error('Cleanup deadline reached'))
        signal.addEventListener('abort', stop, { once: true })
        if (signal.aborted) stop()
      }),
    ])
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
  }
}

/**
 * All object IDs come from a service-only SQL claim, not the HTTP request.
 * The DB lease is longer than this deadline. On failure, timeout, or ambiguous
 * provider result, leave the durable claim row to expire and retry later.
 */
export async function runAvatarCleanup({ claim, remove, acknowledge }, {
  candidate = null, now = Date.now, deadlineMs = candidate ? TARGET_DEADLINE_MS : DAILY_DEADLINE_MS,
} = {}) {
  if (typeof claim !== 'function' || typeof remove !== 'function' || typeof acknowledge !== 'function' ||
      (candidate !== null && (typeof candidate !== 'string' || !uuid.test(candidate)))) throw new Error('Cleanup not configured')
  const limit = candidate ? 1 : DAILY_CLEANUP_LIMIT
  const operation = candidate ? 'claim' : 'claim_daily'
  const claimRef = randomUUID()
  // No caller-controlled deadline enters the HTTP endpoint. The injectable
  // clock/deadline only makes the bounded runner deterministic in tests.
  const duration = Math.min(candidate ? TARGET_DEADLINE_MS : DAILY_DEADLINE_MS, Math.max(1, Math.trunc(deadlineMs)))
  if (!Number.isFinite(duration)) throw new Error('Invalid cleanup deadline')
  const deadline = now() + duration
  const signal = AbortSignal.timeout(duration)
  const ids = await bounded(() => claim(operation, candidate, claimRef, signal), signal)
  if (!Array.isArray(ids) || ids.length > limit ||
      ids.some(id => typeof id !== 'string' || !uuid.test(id)) ||
      new Set(ids).size !== ids.length || (candidate !== null && ids.some(id => id !== candidate))) {
    throw new Error('Invalid cleanup claim')
  }
  let index = 0
  let completed = 0
  const hasTime = () => !signal.aborted && now() < deadline
  async function worker() {
    while (index < ids.length && hasTime()) {
      const id = ids[index++]
      try {
        // Delete uses exactly the immutable DB-issued path. A missing blob
        // also counts as confirmed deletion under Vercel's idempotent del API.
        await bounded(() => remove(avatarObjectKey(id), signal), signal)
        if (!hasTime()) continue
        const confirmed = await bounded(() => acknowledge(id, claimRef, signal), signal)
        if (Array.isArray(confirmed) && confirmed.length === 1 && confirmed[0] === id) completed++
      } catch {
        // Never acknowledge an ambiguous or failed deletion. The immutable
        // row stays leased/pending until its next eligible claim.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_WORKERS,ids.length) },worker))
  return { claimed: ids.length, completed, deferred: ids.length - completed }
}

const allowedSecret = secret => typeof secret === 'string' &&
  secret.length >= 32 && secret.length <= 256 && /^[!-~]+$/u.test(secret)
const sha256 = value => createHash('sha256').update(value, 'utf8').digest()

export function cleanCronAuthorization(header, secret) {
  if (!allowedSecret(secret) || typeof header !== 'string' || header.length > 320) return false
  const value = /^Bearer ([!-~]+)$/u.exec(header)?.[1]
  if (!value) return false
  return timingSafeEqual(sha256(value),sha256(secret))
}

export function avatarCleanupHandler({ enabled = false, secret, obtainCleanup } = {}) {
  return async function cleanupRoute(req,res) {
    res.setHeader('Cache-Control','private, no-store, max-age=0')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Robots-Tag','noindex')
    const reply = (status,data) => res.status(status).json(data)
    if (req.method !== 'GET') {
      res.setHeader('Allow','GET')
      return reply(405,{error:'Method not allowed.'})
    }
    // This endpoint is hard-disabled unless a production-only config is
    // supplied by the wrapper. Never contact Auth or Blob before authorization.
    if (!enabled) return reply(404,{error:'Not found.'})
    if (!allowedSecret(secret) || typeof obtainCleanup !== 'function') return reply(503,{error:'Cleanup unavailable.'})
    if (!cleanCronAuthorization(req.headers?.authorization,secret)) return reply(401,{error:'Unauthorized.'})
    if ((typeof req.url === 'string' && req.url.includes('?')) ||
        (req.query && Object.keys(req.query).length > 0) || req.body != null) {
      return reply(400,{error:'No input is accepted.'})
    }
    try {
      const cleanup = await obtainCleanup()
      if (typeof cleanup !== 'function') return reply(503,{error:'Cleanup unavailable.'})
      const result = await cleanup()
      if (!result || !['claimed','completed','deferred'].every(key => Number.isInteger(result[key]) && result[key] >= 0) ||
          result.claimed > DAILY_CLEANUP_LIMIT || result.completed + result.deferred !== result.claimed) {
        return reply(503,{error:'Cleanup unavailable.'})
      }
      return reply(200,{ claimed: result.claimed, completed: result.completed, deferred: result.deferred })
    } catch {
      return reply(503,{error:'Cleanup unavailable.'})
    }
  }
}
