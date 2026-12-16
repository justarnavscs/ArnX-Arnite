const CACHE_PREFIX = 'studio-arnx-'
const CACHE = CACHE_PREFIX + '__BUILD_ID__'
const SHELL = /*__SHELL__*/ []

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
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.search || request.headers.has('authorization') || !SHELL.includes(url.pathname)) return
  const cached = async () => (await caches.open(CACHE)).match(url.pathname)
  if (request.mode === 'navigate') {
    if (url.pathname === '/') {
      event.respondWith(fetch(request).catch(async () => (await cached()) || Response.error()))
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
