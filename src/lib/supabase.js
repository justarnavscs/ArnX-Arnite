import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const passkeysEnabled = import.meta.env.VITE_SUPABASE_PASSKEYS === 'true' &&
  typeof window !== 'undefined' && window.isSecureContext && Boolean(window.PublicKeyCredential)

export const supabase = url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false, experimental: { passkey: passkeysEnabled } },
}) : null

export async function getAuthSettings(signal) {
  const response = await fetch(new URL('/auth/v1/settings', url), { headers: { apikey: key }, signal })
  if (!response.ok) throw new Error('Couldn’t load sign-in settings')
  return response.json()
}

export const authUrl = (path) => new URL(path, window.location.origin).href

export function authResult({ data, error }) {
  if (error) throw error
  return data
}

let callback
export function exchangeCallback() {
  if (callback) return callback
  const url = new URL(window.location.href)
  const code = url.searchParams.get('code')
  const flowId = url.searchParams.get('sb_flow_id')
  const tokenHash = url.searchParams.get('token_hash')
  const type = url.pathname === '/reset' ? 'recovery' : 'signup'
  const failed = url.searchParams.has('error') || url.searchParams.has('error_code')
  if (!code && !tokenHash && !failed) return Promise.resolve(null)
  const next = url.pathname
  window.history.replaceState(window.history.state, '', next)
  if (failed) callback = Promise.reject(new Error('This link is invalid or expired.'))
  else if (tokenHash) callback = supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    .then(authResult).then((data) => ({ ...data, redirectType: type }))
  else callback = supabase.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined).then(authResult)
  const release = () => { callback = undefined }
  callback.then(release, release)
  return callback
}
