import { authResult, supabase } from '../lib/supabase'

export async function pushConfig(signal) {
  const result = await fetch('/api/push', { cache: 'no-store', signal })
  if (!result.ok) throw new Error('Browser notifications are not configured.')
  return result.json()
}

export async function pushAction(action, payload = {}) {
  const session = authResult(await supabase.auth.getSession())?.session
  if (!session?.access_token) throw new Error('Sign in again to continue.')
  const response = await fetch('/api/push', {
    method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: JSON.stringify({ action, ...payload }),
  })
  const value = await response.json().catch(() => null)
  if (response.status === 429) {
    const retry = Number(response.headers.get('Retry-After'))
    throw Object.assign(new Error(value?.error || 'Request limit reached. Wait before trying again.'), {
      retryAfter: retry > 0 && Number.isFinite(retry) ? Math.min(3600, Math.ceil(retry)) : 60,
      cooldown: value?.cooldown === true,
    })
  }
  if (response.status === 428 && value?.stepUpRequired === true) {
    throw Object.assign(new Error('Verify with your authenticator before sending.'), { stepUpRequired: true })
  }
  if (!response.ok || !value) throw new Error(value?.error || 'The server did not confirm the change.')
  return value
}

export function webPushSupported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}
