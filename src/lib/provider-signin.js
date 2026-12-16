import { SITE_URL } from '../config/site.js'

export const SOCIAL_PROVIDERS = ['google', 'github']
export const LIVE_SIGN_IN_URL = new URL('/signin', SITE_URL).href

function parseUrl(value) {
  try { return new URL(value) } catch { return null }
}

export function providerReturnUrl(origin, { localDevelopment = false, secureContext = false, embedded = false } = {}) {
  if (!secureContext || embedded) return null
  const current = parseUrl(origin)
  if (!current || origin !== current.origin) return null
  if (origin === new URL(SITE_URL).origin) return LIVE_SIGN_IN_URL
  if (localDevelopment && ['localhost', '127.0.0.1', '[::1]'].includes(current.hostname) &&
      ['http:', 'https:'].includes(current.protocol)) return new URL('/signin', current).href
  return null
}

export function validateProviderStart(value, { apiUrl, provider, redirectTo }) {
  if (!SOCIAL_PROVIDERS.includes(provider) || !redirectTo) return null
  const url = parseUrl(value)
  const expected = parseUrl(apiUrl)
  if (!url || !expected || url.origin !== expected.origin || url.pathname !== '/auth/v1/authorize' ||
      url.username || url.password || url.hash) return null
  const exact = (key, expectedValue) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === expectedValue
  const allowed = new Set(['provider', 'redirect_to', 'code_challenge', 'code_challenge_method', 'skip_http_redirect', 'sb_flow_id'])
  if (Array.from(url.searchParams.keys()).some(name => !allowed.has(name))) return null
  const challenge = url.searchParams.getAll('code_challenge')
  if (!exact('provider', provider) || !exact('redirect_to', redirectTo) || !exact('code_challenge_method', 's256') ||
      challenge.length !== 1 || !/^[A-Za-z0-9_-]{43}$/u.test(challenge[0])) return null
  return url.href
}
