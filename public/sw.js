const CACHE_PREFIX = 'studio-arnx-'
const CACHE = CACHE_PREFIX + '__BUILD_ID__'
const SHELL = /*__SHELL__*/ []
const READING_CACHE = CACHE + '-public-reading-v1'
const READING_TTL = 15 * 60 * 1000
const READING_LIMIT = 12
const READING_BYTES = 256 * 1024
const READING_PATH = /^\/blog(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/
const READING_BEGIN = '<!--arnite-public-reading:v1-->'
const READING_END = '<!--/arnite-public-reading:v1-->'
const inFlightReading = new Map()
let readingWrites = Promise.resolve()

const isTemporaryFailure = (response) => [502, 503, 504].includes(response.status)

function enqueueReadingWrite(action) {
  const queued = readingWrites.then(action)
  readingWrites = queued.catch(() => {})
  return readingWrites
}

async function readBoundedHtml(response) {
  const length = Number(response.headers.get('content-length'))
  if (length > READING_BYTES || !response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let html = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return html + decoder.decode()
      bytes += value.byteLength
      if (bytes > READING_BYTES) {
        void reader.cancel().catch(() => {})
        return ''
      }
      html += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function readingExpiry(response) {
  return Number(response?.headers.get('x-arnite-reading-expires')) || 0
}

function freshReading(response, now = Date.now()) {
  const expiry = readingExpiry(response)
  return expiry > now && expiry <= now + READING_TTL
}

async function createReadingCopy(response, url) {
  if (response.status !== 200 || response.redirected || response.url !== url.href ||
      response.headers.get('x-arnite-public-reading') !== 'v1' ||
      !/^text\/html\b/i.test(response.headers.get('content-type') || '')) return null
  const html = await readBoundedHtml(response.clone())
  const from = html.indexOf(READING_BEGIN)
  const to = html.indexOf(READING_END, from + READING_BEGIN.length)
  if (from < 0 || to < 0) return null
  // The server marks only its escaped editorial projection. Do not keep cover
  // images or the surrounding document, bundles, scripts or auth shell.
  const reading = html.slice(from + READING_BEGIN.length, to).replace(/<img\b[^>]*>/gi, '')
  if (!reading.startsWith('<main id="public-reading"') || !reading.endsWith('</main>')) return null
  const copy = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Saved reading copy | Arnite</title><style>html{color-scheme:light dark}' +
    'body{margin:0;font:1rem/1.6 system-ui}aside{max-width:44rem;margin:1rem auto;padding:0 1rem}' +
    'a{color:LinkText}</style></head><body><aside><p role="status">' +
    'Arnite couldn’t load this page. This is a recent read-only copy. ' +
    '<a href="' + url.pathname + '">Try again</a>.</p></aside>' + reading + '</body></html>'
  return new Response(copy, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, noarchive',
    'X-Arnite-Reading-Expires': String(Date.now() + READING_TTL),
  } })
}

function currentReadingTicket(url) {
  const state = inFlightReading.get(url.href) || { version: 0, active: 0 }
  const version = ++state.version
  state.active++
  inFlightReading.set(url.href, state)
  return {
    current: () => version === state.version,
    finish: () => {
      if (--state.active === 0) inFlightReading.delete(url.href)
    },
  }
}

async function rememberReading(response, url, ticket) {
  if (isTemporaryFailure(response)) return
  const copy = await createReadingCopy(response, url)
  await enqueueReadingWrite(async () => {
    if (!ticket.current()) return
    const cache = await caches.open(READING_CACHE)
    await cache.delete(url.href)
    if (!copy) return
    const entries = []
    for (const key of await cache.keys()) {
      const saved = await cache.match(key)
      if (!freshReading(saved)) await cache.delete(key)
      else entries.push([key, readingExpiry(saved)])
    }
    entries.sort((a, b) => a[1] - b[1])
    for (const [key] of entries.slice(0, Math.max(0, entries.length - READING_LIMIT + 1))) await cache.delete(key)
    await cache.put(url.href, copy)
  })
}

async function fallbackReading(url) {
  try {
    // A recent authoritative 404 or other completed eviction wins over an offline read.
    await readingWrites
    const cache = await caches.open(READING_CACHE)
    const hit = await cache.match(url.href)
    return freshReading(hit) ? hit : null
  } catch { return null }
}

function handleReading(event, url) {
  const ticket = currentReadingTicket(url)
  const network = fetch(event.request)
  // Register the copy first so cloning starts before the live body is consumed.
  event.waitUntil(network.then((response) => rememberReading(response, url, ticket))
    .catch(() => {}).finally(ticket.finish))
  event.respondWith(network.then(async (response) =>
    isTemporaryFailure(response) ? await fallbackReading(url) || response : response,
  async () => await fallbackReading(url) || Response.error()))
}


self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    // Atomic install. Never let an error page replace the last working shell.
    await cache.addAll(SHELL.map(path => new Request(path, {
      credentials: 'omit', cache: 'reload', redirect: 'error',
    })))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE && key !== READING_CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.search || request.headers.has('authorization')) return
  if (request.mode === 'navigate' && READING_PATH.test(url.pathname)) {
    handleReading(event, url)
    return
  }
  if (!SHELL.includes(url.pathname)) return
  const cached = async () => (await caches.open(CACHE)).match(url.pathname)
  if (request.mode === 'navigate') {
    if (url.pathname === '/') {
      event.respondWith(fetch(request).then(async (response) =>
        isTemporaryFailure(response) ? await cached().catch(() => null) || response : response,
      async () => await cached().catch(() => null) || Response.error()))
    }
    return
  }
  if (url.pathname !== '/') event.respondWith(cached().then(hit => hit || fetch(request)))
})

// Push payloads can open only the public Arnite homepage or an actual article path.
function pushTarget(path) {
  if (typeof path !== 'string' ||
      !['/', '/blog'].includes(path) && !/^\/blog\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path)) return null
  return new URL(path, self.location.origin).href
}

self.addEventListener('push', (event) => {
  let data
  try { data = event.data?.json() } catch { return }
  const target = pushTarget(data?.path)
  if (!target || typeof data.title !== 'string' || typeof data.body !== 'string' ||
      !data.title.trim() || data.title.length > 120 || data.body.length > 200) return
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body, icon: new URL('/icons/icon-192.png', self.location.origin).href,
    badge: new URL('/icons/notification-badge-v1.png', self.location.origin).href, data: { path: data.path },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = pushTarget(event.notification.data?.path)
  if (!target) return
  event.waitUntil((async () => {
    const existing = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .find((item) => item.url === target)
    if (existing) return existing.focus()
    return self.clients.openWindow(target)
  })())
})
