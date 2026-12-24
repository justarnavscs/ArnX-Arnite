import { createClient } from '@supabase/supabase-js'
import { finishSignInCallback, takePendingProvider } from './sign-in-history.js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const passkeysEnabled = import.meta.env.VITE_SUPABASE_PASSKEYS === 'true' &&
  typeof window !== 'undefined' && window.isSecureContext && Boolean(window.PublicKeyCredential)

export const supabase = url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false, experimental: { passkey: passkeysEnabled } },
}) : null

export async function getAuthSettings(signal) {
  const response = await fetch(new URL('/auth/v1/settings', url), {
    headers: { apikey: key }, credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
  })
  if (!response.ok) throw new Error('Couldn’t load sign-in settings')
  return response.json()
}

export const authUrl = (path) => new URL(path, window.location.origin).href

export function authResult({ data, error }) {
  if (error) throw error
  return data
}

function invalidConfirmation() {
  return Object.assign(new Error('Invalid confirmation input'), { code: 'invalid_confirmation_input' })
}

export async function verifyEmailCredential(email, value, purpose = 'signup') {
  if (/^\d{6,10}$/.test(value)) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalidConfirmation()
    return authResult(await supabase.auth.verifyOtp({ email, token: value, type: purpose }))
  }

  let link
  try {
    link = new URL(value)
  } catch {
    throw invalidConfirmation()
  }
  const params = link.searchParams
  const type = params.get('type')
  const typeMatches = type === purpose || (purpose === 'signup' && type === 'email')
  if (link.username || link.password || (type && !typeMatches)) throw invalidConfirmation()

  // The URL is parsed locally. Tokens are sent only to the configured Auth API.
  if (link.origin === new URL(url).origin && link.pathname === '/auth/v1/verify' && typeMatches) {
    const tokenHash = params.get('token')
    if (!tokenHash) throw invalidConfirmation()
    return authResult(await supabase.auth.verifyOtp({ token_hash: tokenHash, type: purpose }))
  }
  const callbackPaths = purpose === 'recovery' ? ['/reset'] : ['/signin', '/verify']
  const arniteCallback = link.origin === window.location.origin && callbackPaths.includes(link.pathname)
  if (arniteCallback) {
    const tokenHash = params.get('token_hash')
    if (tokenHash) return authResult(await supabase.auth.verifyOtp({ token_hash: tokenHash, type: purpose }))
  }
  if (link.origin === 'http://localhost:3000' || arniteCallback) {
    const code = params.get('code')
    if (!code) throw invalidConfirmation()
    const flowId = params.get('sb_flow_id')
    const data = authResult(await supabase.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined))
    if ((data.redirectType === 'recovery') !== (purpose === 'recovery')) throw invalidConfirmation()
    return data
  }
  throw invalidConfirmation()
}

// Recovery never trusts a browser-local user flag or a callback query error.
// Recheck the exact provider session after credential exchange and before any
// password update; a banned/revoked Auth user must not authorize recovery.
export async function confirmRecoverySession(data) {
  const candidate = data?.session
  if (!candidate?.access_token || !candidate.user?.id) throw invalidConfirmation()
  try {
    const signedUser = authResult(await supabase.auth.getUser(candidate.access_token))?.user
    if (signedUser?.id !== candidate.user.id || signedUser.is_anonymous) throw invalidConfirmation()
    return signedUser.id
  } catch (error) {
    // If the provider denied the just-issued recovery session, clear only the
    // same browser session. Do not clear or overwrite an unrelated account.
    try {
      const current = (await supabase.auth.getSession()).data?.session
      if (current?.access_token === candidate.access_token) await supabase.auth.signOut({ scope: 'local' })
    } catch { /* preserve original provider denial */ }
    throw error
  }
}

let callback
export function exchangeCallback() {
  if (callback) return callback
  const url = new URL(window.location.href)
  const path = url.pathname.replace(/\/+$/, '')
  if (!['/signin', '/reset'].includes(path)) return Promise.resolve(null)
  const code = url.searchParams.get('code')
  const flowId = url.searchParams.get('sb_flow_id')
  const tokenHash = url.searchParams.get('token_hash')
  const type = path === '/reset' ? 'recovery' : 'signup'
  const fragment = new URLSearchParams(url.hash.slice(1))
  const failed = [url.searchParams, fragment].some((params) => params.has('error') || params.has('error_code'))
  if (!code && !tokenHash && !failed) return Promise.resolve(null)
  const pendingProvider = path === '/signin' ? takePendingProvider() : null
  const next = url.pathname
  window.history.replaceState(window.history.state, '', next)
  if (failed) callback = Promise.reject(new Error('This link is invalid or expired.'))
  else if (tokenHash) callback = supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    .then(authResult).then((data) => ({ ...data, redirectType: type }))
  else callback = supabase.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined).then(authResult)
  if (!failed && path === '/signin') callback = callback.then((data) => {
    finishSignInCallback(data, pendingProvider, { emailVerification: Boolean(tokenHash) })
    return data
  })
  const release = () => { callback = undefined }
  callback.then(release, release)
  return callback
}
