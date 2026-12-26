import { createClient } from '@supabase/supabase-js'
import { configuredBrowserOrigin, isWebsiteJsonRequest } from '../server/browser-origin.mjs'
import { composePayload, loadSettings, safeEndpoint, safeSubscription, sendBatch, uuid } from '../server/browser-push.mjs'

function makeBackend(env) {
  try {
    const url = new URL(env.ARNITE_PUSH_SUPABASE_URL || env.VITE_SUPABASE_URL)
    const serviceKey = env.ARNITE_PUSH_SUPABASE_SERVICE_KEY || env.SUPABASE_SECRET_KEY
    if (url.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/u.test(url.hostname) || url.href !== url.origin + '/' ||
        !serviceKey) return null
    return createClient(url.href, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (resource, init) => fetch(resource, { ...init, redirect: 'error',
        signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) }) },
    })
  } catch { return null }
}

function decodedBody(req) {
  const supplied = req.body
  try {
    if (Number(req.headers['content-length'] || 0) > 8000 || !supplied) return null
    const text = typeof supplied === 'string' ? supplied : JSON.stringify(supplied)
    if (Buffer.byteLength(text) > 8000) return null
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}

function responseFor(error) {
  if (error?.code === 'PT428') return [403, 'Verify a fresh authenticator in Your account before sending.']
  if (error?.code === 'PT429') return [429, 'Too many changes. Wait and try again.']
  if (error?.code === 'PT409') return [409, 'This action was already attempted or exceeded the subscription limit.']
  if (error?.code === '42501') return [403, 'This account cannot make the change.']
  return [503, 'The server could not confirm the change.']
}

export function coownerPushProof(claims, actor, now = Math.floor(Date.now()/1000)) {
  if (!claims || claims.sub !== actor || claims.role !== 'authenticated' ||
      claims.aud !== 'authenticated' || claims.aal !== 'aal2' ||
      claims.is_anonymous !== false || claims.client_id != null ||
      !uuid.test(claims.session_id ?? '') || !Number.isSafeInteger(claims.exp) || claims.exp <= now) return null
  const proof = Math.max(-Infinity, ...(Array.isArray(claims.amr) ? claims.amr : [])
    .filter(x => x?.method === 'totp' && Number.isSafeInteger(x.timestamp)).map(x => x.timestamp))
  return proof < now-300 || proof > now+10 ? null : { session_ref: claims.session_id, proof_at: proof }
}

export function pushHandler({ backend, settings, delivery, canaryGuard = false, delegatedPush = false } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const reply = (status, data) => { res.status(status).json(data) }
    if (req.method === 'GET' && req.query?.view === 'health') return reply(200, { enabled: Boolean(backend && settings?.vapid) })
    if (req.method === 'GET') return reply(200, {
      enabled: Boolean(backend && settings?.vapid), manageable: Boolean(backend && settings?.origin),
      publicKey: backend ? settings?.vapid?.publicKey || null : null,
    })
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST')
      return reply(405, { error: 'Method not allowed.' })
    }
    if (!backend || !settings?.origin) return reply(503, { error: 'Browser notifications are not configured.' })
    if (!isWebsiteJsonRequest(req.headers, settings.origin)) {
      return reply(403, { error: 'Request must come from this site.' })
    }
    const token = /^Bearer ([A-Za-z0-9_.-]{1,6000})$/u.exec(req.headers.authorization || '')?.[1]
    const input = decodedBody(req)
    if (!token) return reply(401, { error: 'Sign in again to continue.' })
    if (!input) return reply(400, { error: 'Invalid request.' })

    try {
      const auth = await backend.auth.getUser(token)
      const actor = auth.data?.user?.id
      if (auth.error || !actor || !uuid.test(actor)) return reply(401, { error: 'Sign in again to continue.' })

      // Isolated proposal; flag remains off until a separately-reviewed migration and rollout.
      if (canaryGuard) {
        const allowed = await backend.rpc('arnite_canary_phase2_actor_allowed', { actor })
        if (allowed.error) return reply(503, { error: 'Could not verify account access.' })
        if (allowed.data !== true) return reply(403, { error: 'This account cannot make the change.' })
      }

      if (['add', 'status', 'remove'].includes(input.action)) {
        const subscription = input.action === 'add' ? safeSubscription(input.subscription) : null
        const address = input.action === 'add' ? subscription?.endpoint : safeEndpoint(input.endpoint)
        if (!address) return reply(400, { error: 'This browser push service is unsupported or the subscription is invalid.' })
        if (input.action === 'add' && !settings.vapid) return reply(503, { error: 'Browser notifications are not enabled yet.' })
        const result = await backend.rpc('arnite_push_subscription', { actor, operation: input.action, address,
          public_key: subscription?.keys.p256dh || null, secret: subscription?.keys.auth || null })
        if (result.error) throw result.error
        return reply(200, { active: Boolean(result.data) })
      }

      if (input.action !== 'broadcast' || typeof input.requestId !== 'string' || !uuid.test(input.requestId)) {
        return reply(400, { error: 'Invalid send request.' })
      }
      if (!settings.vapid) return reply(503, { error: 'Browser notifications are not enabled yet.' })
      const role = await backend.from('arnite_profiles').select('role').eq('id', actor).maybeSingle()
      if (role.error) throw role.error
      const delegated = canaryGuard && delegatedPush && role.data?.role === 'co_owner'
      if (role.data?.role !== 'owner' && !delegated) return reply(403, { error: delegatedPush && canaryGuard ? 'This account cannot send browser notifications.' : 'Only the site owner can send browser notifications.' })
      let proof = null
      if (delegated) {
        const signed = await backend.auth.getClaims(token)
        proof = !signed.error && coownerPushProof(signed.data?.claims, actor)
        if (!proof) return reply(403, { error: 'Verify a fresh authenticator in Your account before sending.' })
      }
      let post
      if (input.kind === 'post') {
        if (typeof input.postId !== 'string' || !uuid.test(input.postId)) return reply(400, { error: 'Select a published article.' })
        const result = await backend.from('arnite_posts').select('id,title,summary,published').eq('id', input.postId).eq('published', true).maybeSingle()
        if (result.error) throw result.error
        post = result.data
      }
      const payload = composePayload(input, post)
      if (!payload) return reply(400, { error: 'Supply a short update or select a published article.' })
      const claim = await backend.rpc(delegated ? 'arnite_claim_coowner_push' : 'arnite_claim_push_broadcast', { actor, request_id: input.requestId, ...(delegated ? proof : {}) })
      if (claim.error?.code === 'PT429') {
        // The caller's own activity log provides the precise last claim time.
        res.setHeader('Retry-After', '300')
        return reply(429, { error: 'Broadcasts are limited to one every five minutes.', cooldown: true })
      }
      if (claim.error) throw claim.error
      const rows = claim.data || []
      if (!Array.isArray(rows) || rows.length > 64) return reply(503, { error: 'The send was not started because the audience could not be confirmed.' })
      const totals = await sendBatch(rows, payload, settings.vapid, async (row) => {
        const cleanup = await backend.rpc('arnite_prune_push_subscription', { address: row.endpoint, public_key: row.p256dh, secret: row.auth_secret })
        if (cleanup.error) throw cleanup.error
      }, delivery)
      // This records observations only: never retry a send because logging failed.
      // Older deployments/migrations may not yet support this RPC.
      try {
        const recorded = backend.rpc(delegated ? 'arnite_record_coowner_push' : 'arnite_record_push_activity', {
          actor, request_id: input.requestId, attempted_count: totals.attempted,
          accepted_count: totals.accepted, expired_count: totals.expired,
          failed_count: totals.failed, cleanup_count: totals.cleanupFailures,
        })
        if (typeof recorded.abortSignal === 'function') await recorded.abortSignal(AbortSignal.timeout(1200))
        else await recorded
      } catch { /* Sending behavior stays unchanged while logging is rolled out. */ }
      return reply(200, totals)
    } catch (error) {
      const [status, message] = responseFor(error)
      return reply(status, { error: message })
    }
  }
}

export function createConfiguredPushHandler(env = process.env) {
  const settings = loadSettings(env)
  const approved = configuredBrowserOrigin(settings.origin, env)
  return pushHandler({ backend: makeBackend(env), settings: approved ? settings : { origin: '', vapid: undefined }, canaryGuard: env.ARNITE_CANARY_PHASE2_SERVICE_GUARD === 'true', delegatedPush: env.ARNITE_COOWNER_PUSH_ENABLED === 'true' && env.ARNITE_CANARY_PHASE2_SERVICE_GUARD === 'true' })
}

export default createConfiguredPushHandler()
