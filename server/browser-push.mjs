import { createECDH, ECDH } from 'node:crypto'
import { generateRequestDetails } from 'web-push'

const endpointPatterns = new Map([
  ['fcm.googleapis.com', /^\/fcm\/send\/[A-Za-z0-9_:-]{16,1800}$/u],
  ['updates.push.services.mozilla.com', /^\/wpush\/v2\/[A-Za-z0-9_-]{16,1800}={0,2}$/u],
  ['web.push.apple.com', /^\/[A-Za-z0-9_-]{16,1800}$/u],
])
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function safeEndpoint(input) {
  if (typeof input !== 'string' || input.length > 2048 || !input.startsWith('https://')) return null
  try {
    const url = new URL(input)
    if (url.href !== input || url.username || url.password || url.port || url.search || url.hash ||
        !endpointPatterns.get(url.hostname)?.test(url.pathname)) return null
    return url.href
  } catch { return null }
}

function base64bytes(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length !== Math.ceil(bytes * 4 / 3)) return null
  const decoded = Buffer.from(value, 'base64url')
  return decoded.length === bytes && decoded.toString('base64url') === value ? decoded : null
}

export function safeSubscription(subscription) {
  const endpoint = safeEndpoint(subscription?.endpoint)
  const p256dh = base64bytes(subscription?.keys?.p256dh, 65)
  const auth = base64bytes(subscription?.keys?.auth, 16)
  if (!endpoint || !p256dh || !auth || p256dh[0] !== 4) return null
  try {
    ECDH.convertKey(p256dh, 'prime256v1')
    return { endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } }
  } catch { return null }
}

export function loadSettings(env = process.env) {
  let origin = ''
  let vapid
  const publicKey = env.ARNITE_PUSH_PUBLIC_KEY
  const privateKey = env.ARNITE_PUSH_PRIVATE_KEY
  try {
    const site = new URL(env.ARNITE_PUSH_ORIGIN)
    if (site.protocol === 'https:' && site.href === site.origin + '/' && !site.username && !site.password) origin = site.origin
    const pub = base64bytes(publicKey, 65)
    const priv = base64bytes(privateKey, 32)
    if (origin && pub && priv) {
      const key = createECDH('prime256v1')
      key.setPrivateKey(priv)
      if (key.getPublicKey().equals(pub)) vapid = { subject: origin, publicKey, privateKey }
    }
  } catch { /* No prompts or sends unless the configuration is valid. */ }
  return { origin, vapid }
}

export function composePayload(input, post) {
  if (input.kind === 'post' && post?.published && post.id === input.postId && uuid.test(post.id)) {
    return { title: String(post.title).trim().slice(0, 120), body: String(post.summary).trim().slice(0, 200), path: '/blog/' + post.id }
  }
  if (input.kind !== 'update' || typeof input.title !== 'string' || typeof input.body !== 'string') return null
  const title = input.title.trim()
  const body = input.body.trim()
  if (!title || title.length > 120 || !body || body.length > 200 ||
      /[\r\n]/u.test(title) || /[\r\n]/u.test(body)) return null
  return { title, body, path: '/' }
}

export async function sendPush(row, payload, vapid, request = fetch) {
  const recipient = safeSubscription({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth_secret } })
  if (!recipient || !vapid) return 'failed'
  try {
    const details = generateRequestDetails(recipient, JSON.stringify(payload), { TTL: 3600, vapidDetails: vapid })
    if (details.endpoint !== recipient.endpoint) return 'failed'
    const response = await request(recipient.endpoint, {
      method: 'POST', headers: details.headers, body: details.body,
      redirect: 'manual', signal: AbortSignal.timeout(3500),
    })
    void response.body?.cancel().catch(() => {})
    if (response.status === 404 || response.status === 410) return 'expired'
    return response.ok ? 'accepted' : 'failed'
  } catch { return 'failed' }
}

export async function sendBatch(rows, payload, vapid, prune, delivery = sendPush) {
  const results = { attempted: 0, accepted: 0, expired: 0, failed: 0, cleanupFailures: 0 }
  for (let i = 0; i < rows.length; i += 16) {
    const batch = await Promise.all(rows.slice(i, i + 16).map(async (row) => {
      try { return await delivery(row, payload, vapid) }
      catch { return 'failed' }
    }))
    for (let j = 0; j < batch.length; j++) {
      const result = batch[j] === 'accepted' || batch[j] === 'expired' ? batch[j] : 'failed'
      results[result]++
      results.attempted++
    }
    const expired = rows.slice(i, i + 16).filter((_row, j) => batch[j] === 'expired')
    await Promise.all(expired.map(async (row) => {
      try { await prune(row) } catch { results.cleanupFailures++ }
    }))
  }
  return results
}
