// Operator-only, read-only smoke check. No new Vercel function, no credentials,
// no external telemetry, no body/URL/error details returned or logged.
const origin = 'https://www.arnite.me'
const routes = [
  { path: '/', kind: 'html' },
  { path: '/blog', kind: 'html' },
  { path: '/api/push?view=health', field: 'enabled' },
  { path: '/api/newsletter', field: 'available' },
]

async function readinessField(response, field) {
  // Public readiness endpoints are tiny and contain only a boolean. Bound
  // reads even if an upstream incorrectly returns a large response.
  if (!response.body || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '')) return null
  const reader = response.body.getReader()
  let bytes = 0, text = ''
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 512) return null
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    const data = JSON.parse(text)
    return (typeof data?.[field] === 'boolean' && Object.keys(data).length === 1) ? data[field] : null
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function probe(route, fetcher) {
  let response
  try {
    response = await fetcher(origin + route.path, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok || response.status !== 200) return 'unavailable'
    if (route.kind === 'html') {
      return /^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '') ? 'reachable' : 'unavailable'
    }
    const ready = await readinessField(response, route.field)
    return ready === true ? 'reachable' : ready === false ? 'not-ready' : 'unavailable'
  } catch { return 'unavailable' }
  finally {
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
  }
}

export async function checkServiceHealth(fetcher = fetch) {
  const outcomes = await Promise.all(routes.map(route => probe(route, fetcher)))
  const reachable = outcomes.filter(x => x === 'reachable').length
  const notReady = outcomes.filter(x => x === 'not-ready').length
  const unavailable = outcomes.filter(x => x === 'unavailable').length
  // Do not infer outage from optional-feature configuration, or claim that
  // these unauthenticated endpoints prove authenticated writes or provider uptime.
  return { status: unavailable ? 'unavailable' : notReady ? 'attention' : 'reachable', reachable, notReady, unavailable }
}
