import { isWebsiteJsonRequest } from './browser-origin.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const reference = /^[A-Za-z0-9_-]{1,180}$/
const isUuid = value => typeof value === 'string' && uuid.test(value)
const isReference = value => typeof value === 'string' && reference.test(value)
const methods = ['admit', 'authenticate', 'intent', 'challenge', 'verify', 'finalize']
const responses = {
  unavailable: 'Account deletion is unavailable.',
  invalid: 'Invalid request.',
  verify: 'Verification was not confirmed. Check the code or start again.',
  unauthorized: 'Sign in again to continue.',
  limited: 'Too many attempts. Wait before trying again.',
  uncertain: 'The server could not confirm the result. Do not retry this request.'
}

function decodedBody(req) {
  try {
    const supplied = req.body
    if (!supplied || Number(req.headers?.['content-length'] ?? 0) > 1024) return null
    const bytes = typeof supplied === 'string' ? supplied : JSON.stringify(supplied)
    if (Buffer.byteLength(bytes) > 1024) return null
    const value = JSON.parse(bytes)
    if (!value || Array.isArray(value) || typeof value !== 'object') return null
    const names = Object.keys(value)
    if (value.action === 'start' && names.length === 1) return value
    if (value.action === 'verify' && names.length === 3 && isUuid(value.intentId) && typeof value.code === 'string' && /^\d{6}$/.test(value.code)) return value
    if (value.action === 'finalize' && names.length === 3 && value.confirm === 'DELETE' && isUuid(value.proofId)) return value
    return null
  } catch { return null }
}

export function createDeletionHandler({ backend, origin } = {}) {
  const configured = Boolean(origin && backend && methods.every(name => typeof backend[name] === 'function'))
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reply = (status, data) => res.status(status).json(data)
    const error = (status, label) => reply(status, { error: responses[label] })
    if (req.method === 'GET') return reply(200, { enabled: configured })
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST')
      return error(405, 'invalid')
    }
    if (!configured) return error(503, 'unavailable')
    if (!isWebsiteJsonRequest(req.headers, origin)) return error(403, 'unavailable')
    const authHeader = req.headers?.authorization
    const token = typeof authHeader === 'string' ? /^Bearer ([A-Za-z0-9_.-]{1,6000})$/.exec(authHeader)?.[1] : null
    if (!token) return error(401, 'unauthorized')
    const input = decodedBody(req)
    if (!input) return error(400, 'invalid')

    try {
      // The injected adapter must durably admit requests at the trusted ingress;
      // ignore client-supplied identity, session and forwarding headers.
      if (await backend.admit(req) !== true) return error(429, 'limited')
      const session = await backend.authenticate(token)
      if (!session || !isUuid(session.actor) || !isUuid(session.session)) return error(401, 'unauthorized')
      const context = { actor: session.actor, session: session.session }
      if (input.action === 'start') {
        const issued = await backend.intent('start', context)
        if (!isUuid(issued?.intentId)) return error(503, 'unavailable')
        const bound = { ...context, intentId: issued.intentId }
        const challenge = await backend.challenge({ ...bound, token })
        if (!isReference(challenge?.challengeId) || challenge.actor !== context.actor || challenge.session !== context.session) return error(503, 'unavailable')
        await backend.intent('bind', { ...bound, challengeId: challenge.challengeId })
        return reply(200, { intentId: issued.intentId })
      }
      if (input.action === 'verify') {
        const bound = { ...context, intentId: input.intentId }
        const claim = await backend.intent('claim', bound)
        if (!isReference(claim?.challengeId) || !isUuid(claim?.lease)) return error(403, 'unavailable')
        const attempt = { ...bound, lease: claim.lease }
        const stepUp = await backend.verify({ ...bound, challengeId: claim.challengeId, token, code: input.code })
        // A verified result must identify this exact account, session and
        // provider challenge. No provider errors or raw secrets reach the UI.
        if (stepUp?.verified === true && stepUp.actor === context.actor && stepUp.session === context.session &&
            stepUp.challengeId === claim.challengeId) {
          const proof = await backend.intent('verified', attempt)
          return isUuid(proof?.proofId) ? reply(200, { proofId: proof.proofId }) : error(503, 'unavailable')
        }
        // Only a conclusive wrong code reopens verification. Timeouts and
        // other ambiguous outcomes keep the lease locked; do not retry blindly.
        if (stepUp?.status === 'invalid_code' && stepUp.verified === false) {
          await backend.intent('rejected', attempt)
          return error(400, 'verify')
        }
        return error(503, 'unavailable')
      }
      const deleted = await backend.finalize({ ...context, proofId: input.proofId })
      return deleted === true ? reply(200, { deleted: true }) : error(503, 'uncertain')
    } catch (cause) {
      if (cause?.code === 'PT429') return error(429, 'limited')
      if (cause?.code === '42501') return error(403, 'unavailable')
      // An ambiguous finalize never receives a success or auto-retry hint.
      return error(503, input.action === 'finalize' ? 'uncertain' : 'unavailable')
    }
  }
}
