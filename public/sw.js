const CACHE_PREFIX = 'studio-arnx-'
const CACHE = `${CACHE_PREFIX}v7`
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()))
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
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    if (url.pathname === '/' && !url.search) {
      event.respondWith(fetch(request).catch(() => caches.match('/')))
    }
    return
  }

  if (!url.pathname.startsWith('/assets/') && !SHELL.includes(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const cached = await cache.match(request)
    if (cached) return cached
    const response = await fetch(request)
    if (response.ok) await cache.put(request, response.clone())
    return response
  })())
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
    body: data.body, icon: '/icons/icon-192.png', badge: '/favicon-48.png', data: { path: data.path },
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
