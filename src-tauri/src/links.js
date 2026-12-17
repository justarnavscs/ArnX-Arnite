// Runs on bundled documents only. Native navigation makes the final decision.
document.addEventListener('click', event => {
  if (event.button !== 0 || !(event.target instanceof Element)) return
  const link = event.target.closest('a[href]')
  if (!link) return
  if (link.target === '_blank') link.target = '_self'
  let url
  try { url = new URL(link.href) } catch { return }
  if (url.origin !== location.origin) return
  if (url.pathname === '/privacy' || url.pathname === '/terms') {
    url.pathname += '.html'
    link.href = url.href
  }
  if (link.hasAttribute('download')) {
    link.removeAttribute('download')
    link.href = new URL(url.pathname, 'https://www.arnite.me/').href
  }
}, true)
