// Offline-only verifier prototype. Never attach signing keys to the website.
// An independent trusted checkpoint and public key are caller-provided.
import { createHash, verify } from 'node:crypto'
const hex = /^[a-f0-9]{64}$/
const sha = data => createHash('sha256').update(data).digest('hex')
const validSeq = n => Number.isSafeInteger(n) && n >= 0
export function checkpointBytes(c) {
  return Buffer.from(JSON.stringify(['arnite-audit-checkpoint-v1', c.stream, c.first, c.last, c.previous, c.head, c.at]), 'utf8')
}
export function verifySegment({ rows, checkpoint, signature, publicKey, trusted }) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 10000 ||
      !trusted || !validSeq(trusted.last) || !hex.test(trusted.head) ||
      !checkpoint || checkpoint.stream !== trusted.stream || !validSeq(checkpoint.first) ||
      !validSeq(checkpoint.last) || checkpoint.first !== trusted.last + 1 ||
      checkpoint.last !== checkpoint.first + rows.length - 1 ||
      checkpoint.previous !== trusted.head || !hex.test(checkpoint.head) ||
      typeof checkpoint.at !== 'string' || !Number.isFinite(Date.parse(checkpoint.at)) ||
      !Buffer.isBuffer(signature) || signature.length !== 64 ||
      !verify(null, checkpointBytes(checkpoint), publicKey, signature)) return false
  let prior = trusted.head
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (!r || r.seq !== checkpoint.first + i || r.prev_hash !== prior || !hex.test(r.event_hash) ||
        typeof r.payload !== 'string' || Buffer.byteLength(r.payload) > 4096) return false
    let parsed
    try { parsed = JSON.parse(r.payload) } catch { return false }
    if (!Array.isArray(parsed) || parsed.length !== 9 || parsed[0] !== 'arnite-audit-v1' ||
        parsed[1] !== r.seq || !validSeq(parsed[6]) ||
        !(parsed[7] === null || (typeof parsed[7] === 'string' && hex.test(parsed[7]))) ||
        !(parsed[8] === null || (typeof parsed[8] === 'string' && hex.test(parsed[8])))) return false
    if (sha(Buffer.concat([Buffer.from(prior,'hex'),Buffer.from(r.payload,'utf8')])) !== r.event_hash) return false
    prior = r.event_hash
  }
  return prior === checkpoint.head
}
