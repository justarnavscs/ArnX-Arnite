import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const supabase = url && key ? createClient(url, key, {
  auth: { flowType: 'pkce', detectSessionInUrl: false },
}) : null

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
  const failed = url.searchParams.has('error') || url.searchParams.has('error_code')
  if (!code && !failed) return Promise.resolve(null)
  const next = url.pathname
  window.history.replaceState(window.history.state, '', next)
  callback = failed
    ? Promise.reject(new Error('This link is invalid or expired.'))
    : supabase.auth.exchangeCodeForSession(code).then(authResult)
  const release = () => { callback = undefined }
  callback.then(release, release)
  return callback
}
