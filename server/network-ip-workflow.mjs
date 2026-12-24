// Private, dependency-injected control workflow. The production route is disabled until
// a least-privilege provider with atomic compare-and-apply and the durable owner ledger exist.
import { exactIp, networkSnapshot, planIpChange, ARNITE_NETWORK_HOST } from './network-ip-plan.mjs'

const ORIGIN = 'https://' + ARNITE_NETWORK_HOST
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const ID = /^[A-Za-z0-9_-]{1,180}$/u
const MAX_MFA_AGE_MS = 5 * 60 * 1000
const HEADER_TOKEN = /^Bearer ([A-Za-z0-9_.-]{1,6000})$/u
function reject(status, message) { return { status, body: { error: message } } }
function ok(body) { return { status: 200, body } }
function parseBody(request) {
  try {
    const raw = typeof request.body === 'string' ? request.body : JSON.stringify(request.body)
    if (!raw || Buffer.byteLength(raw) > 2048) return null
    const data = JSON.parse(raw)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  } catch { return null }
}
function freshOwner(owner, now) {
  return owner && UUID.test(owner.id) && UUID.test(owner.sessionId) && owner.creator === true &&
    owner.liveSession === true && owner.policyAcknowledged === true && owner.aal === 'aal2' &&
    owner.method === 'totp' && Number.isSafeInteger(owner.verifiedAt) && owner.verifiedAt <= now &&
    now - owner.verifiedAt <= MAX_MFA_AGE_MS
}
function operationFrom(body) {
  if (!['observe', 'block', 'unblock'].includes(body.operation) ||
      !Number.isSafeInteger(body.version) || body.version < 0 ||
      !UUID.test(body.requestId || '') || !exactIp(body.ip)) return null
  const ip = exactIp(body.ip)
  if (body.operation === 'observe') {
    if (body.id != null) return null
  } else if (!ID.test(body.id || '')) return null
  return { operation: body.operation, version: body.version, requestId: body.requestId, id: body.id, ip }
}

// Adapter requirements:
// authorizeOwner validates the bearer at Auth, the creator identity pinned in the DB, current
// account policy, auth.sessions row, and server-recorded authenticated TOTP timestamp.
// trustedNetwork resolves only authenticated ingress metadata; it also supplies an independently
// verified recovery channel and protected address list (never headers/body provided by clients).
// ledger.claim transaction: enforce rate limits including owner, unique requestId, global lease,
// actor/session/action/IP/version binding, current MFA check and append audit attempt before returning
// granted. Unresolved attempts hold lease until provider reconciliation outside client requests.
// provider.readActive returns authoritative config; conditionalPatch atomically compares expected
// version and exact target before changing only the one planned operation. No blind PATCH fallback.
// reviewObserved is server-generated evidence of prior observed traffic + deliberate owner review;
// receipt is bound to actor/session/rule/IP/version and expires (never trust a reviewed boolean).
export function networkIpWorkflow({ provider, ledger, authorizeOwner, trustedNetwork, reviewObserved, clock = Date.now } = {}) {
  const connected = Boolean(provider?.readActive && provider?.conditionalPatch && ledger?.claim &&
    ledger?.finish && authorizeOwner && trustedNetwork && reviewObserved)
  return async function handle(request) {
    if (!connected) return reject(503, 'Network control is not connected.')
    const h = request.headers || {}
    if (request.method !== 'POST') return reject(405, 'Method not allowed.')
    if (h.origin !== ORIGIN || h['sec-fetch-site'] !== 'same-origin' ||
      !/^application\/json(?:\s*;|$)/iu.test(h['content-type'] || '')) return reject(403, 'Request must come from this site.')
    const token = HEADER_TOKEN.exec(h.authorization || '')?.[1]
    if (!token) return reject(401, 'Sign in again.')
    const body = parseBody(request)
    if (!body) return reject(400, 'Invalid request.')
    const input = body.action === 'change' ? operationFrom(body) : null
    if (body.action !== 'list' && !input) return reject(400, 'Invalid request.')
    let claimId = null
    let sent = false
    try {
      const owner = await authorizeOwner(token)
      if (!owner || owner.creator !== true || owner.liveSession !== true || owner.policyAcknowledged !== true)
        return reject(403, 'Only the verified creator can manage network blocks.')
      if (!freshOwner(owner, clock())) return reject(428, 'Verify with your authenticator again.')
      const network = await trustedNetwork(request)
      if (!network?.recoveryVerified || !exactIp(network.ownerIp) ||
          !Array.isArray(network.protectedIps) || network.protectedIps.length < 1 ||
          network.protectedIps.some(ip => !exactIp(ip))) return reject(503, 'Recovery network not verified.')
      // Apply durable admission limits to reads as well as mutations before any provider fetch.
      const claim = await ledger.claim({ actor: owner.id, session: owner.sessionId,
        verifiedAt: owner.verifiedAt, operation: input?.operation || 'list',
        requestId: input?.requestId || null, ip: input?.ip || null,
        ruleId: input?.id || null, version: input?.version ?? null })
      if (claim?.status === 'duplicate') return reject(409, 'Request already attempted; refresh before taking another action.')
      if (claim?.status === 'rate') return reject(429, 'Wait before making another request.')
      if (claim?.status !== 'granted' || !UUID.test(claim.id || '')) return reject(409, 'Another change is awaiting verification.')
      claimId = claim.id
      const config = await provider.readActive()
      if (!input) {
        const snapshot = networkSnapshot(config)
        await ledger.finish(claimId, 'read')
        claimId = null
        return ok(snapshot)
      }
      const reviewed = input.operation === 'block' && await reviewObserved({
        actor: owner.id, session: owner.sessionId, version: input.version, id: input.id, ip: input.ip,
      }) === true
      const patch = planIpChange({
        config, input, ownerIp: network.ownerIp, protectedIps: network.protectedIps, reviewed,
      })
      // Re-check authorization after the provider read/review. Session revocation or expired MFA
      // before the mutation must not permit the old request to advance.
      const again = await authorizeOwner(token)
      if (!freshOwner(again, clock()) || again.id !== owner.id || again.sessionId !== owner.sessionId) {
        await ledger.finish(claimId, 'rejected')
        claimId = null
        return reject(428, 'Verify with your authenticator again.')
      }
      sent = true
      const result = await provider.conditionalPatch({ expectedVersion: config.version, patch })
      if (result?.status === 'conflict') {
        await ledger.finish(claimId, 'conflict')
        claimId = null
        return reject(409, 'Firewall changed; refresh and review.')
      }
      // An accepted response alone is not proof. Read again and confirm the exact intended rule state.
      const snapshot = networkSnapshot(await provider.readActive())
      const matches = snapshot.rules.filter(row => row.ip === input.ip)
      const expected = input.operation === 'observe' ? 'log' : input.operation === 'block' ? 'deny' : null
      const confirmed = result?.status === 'applied' && snapshot.version > config.version &&
        (expected === null ? !matches.some(row => row.id === input.id) :
          matches.length === 1 && matches[0].action === expected &&
          (input.operation === 'observe' || matches[0].id === input.id))
      if (!confirmed) throw new Error('Provider outcome unknown')
      await ledger.finish(claimId, 'verified')
      claimId = null
      return ok(snapshot)
    } catch (error) {
      if (claimId) {
        // No retries after an uncertain provider mutation. The durable ledger must retain the lease
        // on unknown status (including interruption before record) until independent reconciliation.
        try { await ledger.finish(claimId, sent ? 'unknown' : 'rejected') } catch { /* Fail closed. */ }
      }
      if (!sent && error?.code === 'IP_CHANGE_REJECTED') return reject(409, error.message)
      return reject(503, sent ? 'Firewall result could not be confirmed. Refresh and reconcile before retrying.' : 'Network control could not be verified.')
    }
  }
}
