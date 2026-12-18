import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path, encoding) => readFile(new URL('../../' + path, import.meta.url), encoding)
const watch = 'https://www.arnite.me/videos/shopx-trp.html'
const files = {
  'shopx-trp-solo-thumbnail.jpg':'7ad72a09ff9ef7c32ad5373b6e6ee7541e73642748c159dded4a3a81d8d8e9de',
  'shopx-trp-solo-offline-demo.mp4':'e9f4c51ad9a60aa997dc1a92b0ee409be9dcc336e249f9afc8f22b44cc041105',
}

test('public watch page uses exact synthetic assets, native controls, canonical URL, and matching structured fields', async () => {
  const [html, guide, home, config] = await Promise.all([
    read('public/videos/shopx-trp.html','utf8'), read('public/guides/shopx-offline-checkout.html','utf8'),
    read('src/Portfolio.jsx','utf8'), read('vercel.json','utf8'),
  ])
  assert.ok(html.includes('<link rel="canonical" href="' + watch + '">'))
  assert.match(html,/sample data/i)
  assert.match(html,/<video controls playsinline/)
  assert.doesNotMatch(html,/<video[^>]*\bautoplay\b/)
  const meta = JSON.parse(html.split('application/ld+json">')[1].split('</script>')[0])
  assert.equal(meta['@type'],'VideoObject')
  assert.equal(meta.duration,'PT35S')
  assert.equal(meta.uploadDate, '2026-12-18')
  const printable = 'public/guides/shopx-trp-solo-offline-checkout-guide.pdf'
  assert.equal((await read(printable)).subarray(0,5).toString('ascii'), '%PDF-')
  const printableLink = 'href="/guides/shopx-trp-solo-offline-checkout-guide.pdf"'
  assert.ok(html.includes(printableLink) && guide.includes(printableLink))
  assert.ok(home.includes('href="/videos/shopx-trp.html"'))
  assert.ok(html.includes('href="/guides/shopx-offline-checkout.html"'))
  assert.ok(guide.includes('href="/videos/shopx-trp.html"'))
  const policy = JSON.parse(config).headers.find(entry => entry.source === '/videos/shopx-trp.html').headers[0].value
  assert.match(policy,/media-src 'self'/)
  assert.match(policy,/script-src 'none'/)
  for (const [name,sha] of Object.entries(files)) {
    const bytes = await read('public/videos/' + name)
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha)
    assert.ok(html.includes('="/videos/' + name + '"'))
  }
})
