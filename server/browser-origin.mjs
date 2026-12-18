// Browser request hardening for Arnite's own interactive JSON mutation routes.
export const ARNITE_ORIGIN = 'https://www.arnite.me'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MODES = new Set(['cors', 'same-origin'])

export function configuredBrowserOrigin(value, env = process.env) {
  if (typeof value !== 'string') return ''
  let url
  try { url = new URL(value) } catch { return '' }
  if (value !== url.origin && value !== url.origin + '/') return ''

  // Preview is opt-in: the route's configured origin must also be this exact
  // deployment or branch hostname, from Vercel's server-side environment.
  if (env.VERCEL_ENV === 'preview') {
    return url.protocol === 'https:' && url.port === '' &&
      [env.VERCEL_URL, env.VERCEL_BRANCH_URL].includes(url.host) ? url.origin : ''
  }

  if (url.origin === ARNITE_ORIGIN) return ARNITE_ORIGIN
  if (env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production') return ''
  if (!env.VERCEL_ENV && !env.VERCEL && env.NODE_ENV === 'test') {
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) ? url.origin : ''
  }
  const localDevelopment = env.VERCEL_ENV === 'development' || (!env.VERCEL_ENV && env.NODE_ENV === 'development')
  if (localDevelopment && url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url.origin
  return ''
}

const opt = (value, allow) => value === null || value === undefined || allow(value)

export function isWebsiteJsonRequest(headers, exactOrigin) {
  const get = typeof headers?.get === 'function'
    ? name => headers.get(name)
    : name => headers?.[name]
  // An Origin header is required, but it is a browser CSRF signal, not a
  // credential. Callers must still validate identity, role and other guards.
  if (!exactOrigin || get('origin') !== exactOrigin) return false
  const type = get('content-type')
  if (typeof type !== 'string' || type.split(';')[0].trim().toLowerCase() !== 'application/json') return false

  // Older browser engines may omit Fetch Metadata. If sent, it must agree
  // with an in-page same-origin fetch, never navigation or cross-site embedding.
  return opt(get('sec-fetch-site'), value => value === 'same-origin') &&
    opt(get('sec-fetch-mode'), value => MODES.has(value)) &&
    opt(get('sec-fetch-dest'), value => value === 'empty') &&
    opt(get('sec-fetch-user'), () => false)
}
