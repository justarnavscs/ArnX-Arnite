import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { senderStatus } from './readiness.mjs'
import { ARNITE_ORIGIN, configuredBrowserOrigin, isWebsiteJsonRequest } from '../browser-origin.mjs'
import { ACCOUNT_POLICY_VERSION } from '../../src/config/account-policy.js'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const SECRET = /^[0-9a-f]{64}$/
const EMAIL = /^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i
const MAX_BODY = 12000
const RESEND_URL = 'https://api.resend.com/emails'

const json = (value, status = 200, extraHeaders = {}) => Response.json(value, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', ...extraHeaders },
})

function parseUrl(value) {
  try { return new URL(value) } catch { return null }
}

function configFor(env) {
  const source = parseUrl(env.SUPABASE_URL || env.VITE_SUPABASE_URL)
  const origin = parseUrl(env.ARNITE_SITE_ORIGIN || ARNITE_ORIGIN)
  const site = configuredBrowserOrigin(env.ARNITE_SITE_ORIGIN || ARNITE_ORIGIN, env)
  const ownedSite = origin && (origin.protocol === 'https:' || (env.NODE_ENV === 'test' && origin.hostname === '127.0.0.1'))
  const trustedDatabase = source?.protocol === 'https:' && source.href === source.origin + '/'
    && (env.NODE_ENV !== 'production' || /^[a-z0-9]+\.supabase\.co$/i.test(source.host))
  const database = trustedDatabase && !source.username && !source.password && ownedSite
    && !origin.username && !origin.password && env.SUPABASE_SECRET_KEY && env.VITE_SUPABASE_PUBLISHABLE_KEY
    && SECRET.test(env.ARNITE_NEWSLETTER_TOKEN_KEY || '')
  const sender = (env.ARNITE_MAIL_FROM || '').trim()
  const postal = (env.ARNITE_MAIL_POSTAL_ADDRESS || '').trim()
  const validSender = sender.length <= 200 && /^([^<>\x00-\x1f\x7f]{1,80} <)?[^\s<>,\x00-\x1f\x7f]+@[^\s<>,\x00-\x1f\x7f]+>?$/.test(sender)
  const validPostal = postal.length >= 8 && postal.length <= 350 && !/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(postal)
  const enabled = env.ARNITE_NEWSLETTER_ENABLED === 'true'
  const ready = Boolean(database && site && enabled && env.RESEND_API_KEY && validSender && validPostal)
  return { database, ready, setup: { validSender, validPostal, enabled }, sender, postal, site, source: source?.origin,
    apiKey: env.SUPABASE_SECRET_KEY, publicKey: env.VITE_SUPABASE_PUBLISHABLE_KEY,
    providerKey: env.RESEND_API_KEY, tokenKey: env.ARNITE_NEWSLETTER_TOKEN_KEY }
}

const sha = (value) => createHash('sha256').update(value).digest('hex')
const mac = (key, namespace, value) => createHmac('sha256', Buffer.from(key, 'hex')).update(namespace).update('\0').update(value).digest('hex')
function validMacToken(key, namespace, token) {
  if (typeof token !== 'string' || token.length !== 101) return null
  const [id, signature, extra] = token.split('.')
  return !extra && UUID.test(id) && SECRET.test(signature)
    && timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(mac(key, namespace, id), 'hex')) ? id : null
}

function issueMacToken(key, namespace, id) {
  return id + '.' + mac(key, namespace, id)
}

function authHeaders(key, jwt = '') {
  return { apikey: key, ...(jwt || key.split('.').length === 3 ? { Authorization: 'Bearer ' + (jwt || key) } : {}) }
}

function validEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return email.length <= 254 && EMAIL.test(email) && !email.includes('..') && !email.startsWith('.') && !email.includes('.@') && email.indexOf('@') <= 64 ? email : ''
}

async function bounded(req) {
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY || !req.body) return null
  const reader = req.body.getReader()
  try {
    const bytes = Buffer.alloc(MAX_BODY)
    let offset = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.length > bytes.length - offset) {
        void reader.cancel().catch(() => {})
        return null
      }
      bytes.set(value, offset)
      offset += value.length
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function clientCampaign(row, site) {
  if (!row) return null
  const text = campaignText(row, site, '[recipient-specific link]')
  return {
    id: row.id, category: row.category, subject: row.subject, sender: row.sender, text, total: row.total,
    expires_at: row.expires_at, approved_at: row.approved_at, pending: row.pending, accepted: row.accepted,
    skipped: row.skipped, failed: row.failed, expired: row.expired, next_retry: row.next_retry,
  }
}

function campaignText(row, site, manage) {
  return [
    row.message,
    ...(row.post_id ? ['Read on Arnite: ' + site + '/blog/' + row.post_id] : []),
    'The Studio ArnX\n' + row.postal,
    'You received this because you confirmed ' + (row.category === 'newsletter' ? 'Arnite newsletters.' : 'Arnite new-post alerts.'),
    'Manage preferences or unsubscribe: ' + manage,
  ].join('\n\n')
}

export function createNewsletterHandler({ env = process.env, fetcher = fetch, pause = (ms) => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const c = configFor(env)
  const rpc = async (action, args) => {
    const response = await fetcher(c.source + '/rest/v1/rpc/arnite_newsletter_dispatch', {
      method: 'POST',
      headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, args }),
      redirect: 'error', signal: AbortSignal.timeout(4500),
    })
    if (!response.ok) throw new Error('Database unavailable')
    return response.json()
  }
  async function requireOwner(req) {
    const jwt = req.headers.get('authorization')?.match(/^Bearer ([\w.-]{30,10000})$/)?.[1]
    if (!jwt) return null
    const headers = authHeaders(c.publicKey, jwt)
    const profile = await fetcher(c.source + '/auth/v1/user', { headers, redirect: 'error', signal: AbortSignal.timeout(4500) })
    if (profile.status === 400 || profile.status === 401 || profile.status === 403) return null
    if (!profile.ok) throw new Error('Identity service unavailable')
    const { id } = await profile.json()
    if (typeof id !== 'string' || !UUID.test(id)) return null
    const [role, acknowledgment] = await Promise.all([
      fetcher(c.source + '/rest/v1/arnite_profiles?select=role&id=eq.' + id, { headers, redirect: 'error', signal: AbortSignal.timeout(4500) }),
      fetcher(c.source + '/rest/v1/arnite_account_acknowledgments?select=policy_version&user_id=eq.' + id + '&policy_version=eq.' + ACCOUNT_POLICY_VERSION, { headers, redirect: 'error', signal: AbortSignal.timeout(4500) }),
    ])
    if (!role.ok || !acknowledgment.ok) throw new Error('Permission service unavailable')
    const [rows, policies] = await Promise.all([role.json(), acknowledgment.json()])
    return rows.length === 1 && rows[0]?.role === 'owner' && policies.some(row=>row.policy_version===ACCOUNT_POLICY_VERSION) ? id : null
  }
  async function dispatch(message, key) {
    try {
      const response = await fetcher(RESEND_URL, {
        method: 'POST', headers: { Authorization: 'Bearer ' + c.providerKey, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(message), redirect: 'error', signal: AbortSignal.timeout(4000),
      })
      const receipt = response.ok ? await response.json().catch(() => ({})) : {}
      if (response.ok && typeof receipt.id === 'string' && receipt.id.length > 0 && receipt.id.length < 150) return { provider_id: receipt.id }
      // A bad recipient is terminal, but account configuration, quota and network failures are not.
      const kind = response.status === 422 ? await response.json().catch(() => ({})) : {}
      return { permanent: response.status === 422 && kind.name === 'invalid_recipient', rejected: !response.ok && response.status < 500 && response.status !== 408 }
    } catch { return { permanent: false, rejected: false } }
  }
  return async function handle(req) {
    const requestUrl = parseUrl(req.url)
    const action = requestUrl?.searchParams.get('action') || ''
    if (req.method === 'GET' && !action) return json({ available: c.ready })
    if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: action ? 'POST' : 'GET, POST' })
    if (!c.database) return json({ error: 'Email preferences are temporarily unavailable.' }, 503)
    if (action === 'one-click') {
      // RFC 8058 permits an unauthenticated form POST with this unguessable, purpose-specific token.
      const contentType = req.headers.get('content-type') || ''
      const type = contentType.split(';')[0].trim()
      if (!['application/x-www-form-urlencoded','multipart/form-data'].includes(type))
        return json({error:'Expected an unsubscribe POST.'},400)
      const raw = await bounded(req)
      if (!raw) return json({error:'Expected an unsubscribe POST.'},400)
      const form = await new Response(raw,{headers:{'Content-Type':contentType}}).formData().catch(()=>null)
      if (form?.get('List-Unsubscribe')!=='One-Click' || Array.from(form).length!==1)
        return json({error:'Expected an unsubscribe POST.'},400)
      const id = validMacToken(c.tokenKey, 'list-unsubscribe', requestUrl.searchParams.get('token'))
      if (!id) return json({ error: 'Invalid link.' }, 400)
      try { await rpc('one_click', { id }); return new Response(null,{ status:204, headers:{ 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' } }) }
      catch { return json({ error: 'Could not save unsubscribe. Retry.' }, 503) }
    }
    if (action) return json({ error: 'Not found.' },404)
    if (!isWebsiteJsonRequest(req.headers, c.site))
      return json({ error: 'Request not allowed.' }, 403)
    let data
    try { data = JSON.parse(await bounded(req) || '') } catch { return json({ error: 'Invalid request.' },400) }
    if (!record(data)) return json({ error: 'Invalid request.' },400)
    try {
      const op = data.action
      if (op === 'subscribe') {
        if (!c.ready) return json({ error: 'Subscriptions are not available yet.' },503)
        if (!validEmail(data.email) || typeof data.newsletter !== 'boolean' || typeof data.post_alerts !== 'boolean'
           || (!data.newsletter && !data.post_alerts)) return json({ error: 'Enter an email address and choose at least one update.' },400)
        const email = validEmail(data.email)
        const token = randomBytes(32).toString('hex')
        const hash = sha(token)
        // Vercel overwrites this header with its view of the peer; direct/dev requests share a conservative fallback bucket.
        const supplied = (req.headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim()
        const address = /^[0-9a-f.:]{3,64}$/i.test(supplied) ? supplied : 'unknown'
        const queued = await rpc('subscribe',{ email, hash, newsletter:data.newsletter,post_alerts:data.post_alerts,
          ip_key:'ip:'+mac(c.tokenKey,'rate-ip',address), email_key:'email:'+mac(c.tokenKey,'rate-email',email) })
        if (queued?.queued) {
          const choices = [data.newsletter ? 'Arnite newsletters' : '', data.post_alerts ? 'Arnite new-post alerts' : ''].filter(Boolean)
          const mail = await dispatch({from:c.sender,to:[email],subject:'Confirm your Arnite email updates',
            text:'You requested '+choices.join(' and ')+'. Open this link and confirm your choices within 48 hours:\n\n'
              +c.site+'/notifications#confirm='+token+'\n\nIf you did not request this, ignore this email. Nothing has been subscribed.'}, 'arnite-confirm-'+hash)
          if (!mail.provider_id) {
            if (mail.rejected) await rpc('cancel_token',{hash})
            return json({ error:'The mail service could not confirm the request. Please try again later.' },503)
          }
        }
        return json({ submitted: true },202)
      }
      if (op === 'confirm') {
        if (typeof data.token !== 'string' || !SECRET.test(data.token)) return json({error:'This confirmation link is invalid or expired.'},400)
        const member = await rpc('confirm',{hash:sha(data.token)})
        if (!member) return json({error:'This confirmation link has expired or already been used. You can request a new link on the blog.'},400)
        return json({ newsletter:member.newsletter,post_alerts:member.post_alerts,manage_token:issueMacToken(c.tokenKey,'manage',member.id) })
      }
      if (op === 'preferences' || op === 'withdraw') {
        const id = validMacToken(c.tokenKey,'manage',data.token)
        if (!id) return json({error:'This preferences link is not valid.'},400)
        const values = await rpc(op,{ id,stop_newsletter:data.stop_newsletter === true,stop_alerts:data.stop_alerts === true })
        return values ? json(values) : json({error:'These preferences are no longer available.'},404)
      }
      if (!['check-provider','campaigns','prepare','status','send','prune'].includes(op)) return json({error:'Unknown request.'},400)
      const actor = await requireOwner(req)
      if (!actor) return json({error:'Only the site owner can send Arnite email.'},403)
      if (op === 'check-provider') return json({ ...c.setup, domain: await senderStatus(env, fetcher) })
      if (op === 'campaigns') return json({ available:c.ready,campaigns:await rpc('campaigns',{actor}) })
      if (op === 'prune') return json(await rpc('prune',{actor}))
      if (op === 'prepare') {
        if (!c.ready) return json({error:'The sender is not configured.'},503)
        const category = data.category
        if (!['newsletter','post_alerts'].includes(category)) return json({error:'Choose the type of email.'},400)
        const subject = typeof data.subject === 'string' ? data.subject.trim() : ''
        const message = typeof data.message === 'string' ? data.message.trim() : ''
        if (category==='newsletter' && (!subject || subject.length>120 || /[\u0000-\u001f\u007f]/u.test(subject)
          || !message || message.length>6000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message)))
          return json({error:'Use a subject and a plain-text message.'},400)
        if (category==='post_alerts' && (typeof data.post_id !== 'string' || !UUID.test(data.post_id))) return json({error:'Choose a published article.'},400)
        const campaign = await rpc('prepare',{ actor,category,subject,message,post_id:data.post_id,sender:c.sender,postal:c.postal })
        return campaign ? json(clientCampaign(campaign,c.site)) : json({error:'This article is not published.'},400)
      }
      const campaign_id = data.campaign_id
      if (typeof campaign_id !== 'string' || !UUID.test(campaign_id)) return json({error:'Invalid campaign.'},400)
      let row = await rpc('status',{actor,campaign_id})
      if (!row) return json({error:'Campaign not found.'},404)
      if (op === 'status') return json(clientCampaign(row,c.site))
      if (!c.ready) return json({error:'The sender is not configured.'},503)
      if (data.approval !== true || row.total < 1) return json({error:'Review and explicitly approve an email with recipients first.'},400)
      if (row.expired) return json({error:'This campaign expired. Prepare a new preview to send.'},409)
      if (row.sender!==c.sender || row.postal!==c.postal) return json({error:'Sender details changed. Prepare a new preview.'},409)
      row = await rpc('approve',{actor,campaign_id})
      if (!row) return json({error:'The source article is no longer published, or the campaign expired.'},409)
      let error = ''
      const deadline = Date.now() + 12000
      for (let i = 0; i < 4 && Date.now()<deadline; i++) {
        const recipient = await rpc('claim',{actor,campaign_id})
        if (!recipient) break
        const manage = c.site+'/notifications#manage='+issueMacToken(c.tokenKey,'manage',recipient.member_id)
        const oneClick = c.site+'/api/newsletter?action=one-click&token='+issueMacToken(c.tokenKey,'list-unsubscribe',recipient.member_id)
        const sent = await dispatch({from:row.sender,to:[recipient.email],subject:row.subject,text:campaignText(row,c.site,manage),headers:{
          'List-Unsubscribe':'<'+oneClick+'>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click',
        }}, 'arnite-campaign-'+recipient.id)
        const result = await rpc('finish',{actor,campaign_id,delivery_id:recipient.id,lease_id:recipient.lease_id,
          provider_id:sent.provider_id,permanent:sent.permanent===true})
        if (!result?.recorded) {
          error='The mail service may have accepted the last message, but the database did not confirm it. Check status before retrying.'
          break
        }
        if (!sent.provider_id) {
          error=sent.permanent?'The provider rejected a recipient. Remaining emails were not sent in this batch.':'The mail provider did not confirm this batch. Check provider setup or wait for the retry time.'
          break
        }
        if (i < 3) await pause(600)
      }
      const summary = clientCampaign(await rpc('status',{actor,campaign_id}),c.site)
      return json({ ...summary, ...(error ? { delivery_warning:error } : {}) })
    } catch {
      return json({error:'The request could not be completed. If sending, check campaign status before retrying.'},503)
    }
  }
}
