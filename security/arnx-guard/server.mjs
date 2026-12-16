import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { inspect, LIMIT } from './guard.mjs'

function signingKeys(secret) {
  const keys = (secret || '').trim().split(/\s+/)
  if (keys.length > 2) throw Error('Too many signing keys')
  return keys.map(value => {
    if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(value)) throw Error('Invalid signing key')
    const key = Buffer.from(value.slice(6), 'base64')
    if (key.length < 16 || key.toString('base64').replace(/=+$/, '') !== value.slice(6).replace(/=+$/, '')) {
      throw Error('Invalid signing key')
    }
    return key
  })
}

function verified(keys, id, timestamp, signatures, body) {
  if (!/^[!-~]{1,256}$/.test(id) || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false
  const supplied = signatures.split(' ').filter(v => /^v1,[A-Za-z0-9+/]{43}=$/.test(v))
    .map(v => Buffer.from(v.slice(3), 'base64'))
  let ok = false
  for (const key of keys) {
    const mac = createHmac('sha256', key).update(id + '.' + timestamp + '.').update(body).digest()
    for (const sig of supplied) ok = timingSafeEqual(sig, mac) || ok
  }
  return ok
}

export function makeServer({ secret, tokens, audit = line => console.error(line) }) {
  const keys = signingKeys(secret)
  if (!tokens?.length) throw Error('Missing registry')
  let active = 0
  const server = createServer({ maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 30000 }, async (req, res) => {
    function reply(status, body = {}) {
      if (res.destroyed || res.headersSent) return
      if (status !== 200) res.setHeader('Connection', 'close')
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.url !== '/inference' || req.method !== 'POST') return reply(404)
    if (active >= 2) return reply(503)
    const h = req.headers
    const id = h['webhook-id'], stamp = h['webhook-timestamp'], sig = h['webhook-signature']
    if (!id || !stamp || !sig) return reply(401)
    if (h['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        (h['content-encoding'] && h['content-encoding'] !== 'identity')) return reply(415)
    if (Number(h['content-length']) > LIMIT) return reply(413)
    active++
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > LIMIT) return reply(413)
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks, size)
      if (!verified(keys, id, stamp, sig, raw)) return reply(401)
      const verdict = inspect(raw, tokens, id)
      if (verdict.action === 'deny') {
        audit(JSON.stringify({ time: new Date().toISOString(), event: 'arnx.policy_deny', reference_id: verdict.reference_id }))
      }
      reply(200, verdict)
    } catch { reply(500) }
    finally { active-- }
  })
  server.maxConnections = 32
  server.setTimeout(30000, socket => socket.destroy())
  return server
}
