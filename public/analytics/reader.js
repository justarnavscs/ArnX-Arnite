// Anonymous traffic counts for explicitly opted-in public documents only.
;(function () {
  'use strict'
  const origin = 'https://www.arnite.me'
  const canonicalBookNames = [
    'rewire-your-mind', 'jarvis-ai', 'the-elite-output-matrix',
    'bound-to-ashes', 'the-dopamine-of-seduction', 'ai-the-silicon-generation',
    'the-only-protocol', 'the-universal-ledger', 'the-html-protocol',
    'the-synch-protocol', 'the-only-protocol-audiobook',
  ]
  const books = canonicalBookNames.map(name => '/books/' + name + '.html')
  const article = /^\/blog\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
  function publicPath(value) {
    let parsed
    try { parsed = new URL(value) } catch { return null }
    if (parsed.origin !== origin || parsed.username || parsed.password || parsed.search || parsed.hash) return null
    const path = parsed.pathname
    if (path === '/' || path === '/index.html') return '/'
    if (path === '/blog' || path === '/books.html') return path
    if (article.test(path)) return '/blog/article'
    if (books.includes(path)) return path
    if (/^\/b\/(10[1-9]|11[01])$/.test(path)) return books[Number(path.slice(3)) - 101]
    return null
  }
  function allowed() {
    try {
      if (navigator.globalPrivacyControl === true || ['1', 'yes'].includes(navigator.doNotTrack) ||
          ['1', 'yes'].includes(window.doNotTrack) || navigator.onLine === false) return false
      return JSON.parse(localStorage.getItem('arnite.display.v1') || '{}')?.analytics === true
    } catch { return false }
  }
  // Referrers are populated by the provider separately. Never load its script
  // if an incoming referrer contains a path, query, fragment or credentials
  // that could carry a person's information. Only empty/origin-only is allowed.
  function safeReferrer() {
    if (!document.referrer) return true
    try {
      const referrer = new URL(document.referrer)
      return ['https:', 'http:'].includes(referrer.protocol) &&
        !referrer.username && !referrer.password &&
        referrer.pathname === '/' && !referrer.search && !referrer.hash
    } catch { return false }
  }
  if (!allowed() || !safeReferrer()) return
  const initial = location.href
  const path = publicPath(initial)
  if (!path) return
  const canonical = document.querySelector('link[rel="canonical"]')?.href
  if (publicPath(canonical) !== path) return
  // An article server outage returns its generic shell, which has no canonical.
  // A document only contributes one initial view; no events on SPA auth routes,
  // redirects or any subsequent navigations in the same document.
  let sent = false
  const beforeSend = event => {
    if (sent || !allowed() || !safeReferrer() || !event || event.type !== 'pageview' ||
        event.url !== initial || location.href !== initial || publicPath(event.url) !== path) return null
    sent = true
    return { type: 'pageview', url: origin + path }
  }
  if (window.va || window.vaq || document.querySelector('script[data-arnite-web-analytics]')) return
  // The official HTML integration queues beforeSend before the provider script runs.
  window.va = function () { (window.vaq = window.vaq || []).push(arguments) }
  window.va('beforeSend', beforeSend)
  const script = document.createElement('script')
  script.defer = true
  script.src = '/_vercel/insights/script.js'
  script.referrerPolicy = 'no-referrer'
  script.dataset.arniteWebAnalytics = ''
  document.head.appendChild(script)
})()
