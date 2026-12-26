import test from 'node:test'
import assert from 'node:assert/strict'
import { galleryHtml, imageSitemap, views } from '../../scripts/public-screenshot-gallery.mjs'

test('only allowlisted public screens become first-party crawlable image references', () => {
  assert.deepEqual(views.map(v=>v.route),['/','/books.html','/blog','/#projects','/projects/jarvis.html'])
  const html=galleryHtml()
  const xml=imageSitemap()
  assert.equal((html.match(/<img src=/g)||[]).length,views.length)
  assert.equal((xml.match(/<image:image>/g)||[]).length,views.length)
  assert.match(html,/canonical" href="https:\/\/www\.arnite\.me\/screenshots\.html"/)
  assert.match(xml,/xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1"/)
  assert.doesNotMatch(html,/<script|<iframe|<form|<img[^>]*src="https?:|href="\/(admin|account|signin|site-editor)/i)
  for(const view of views) {
    assert.ok(view.alt.length>30)
    assert.ok(html.includes('src="/screenshots/'+view.slug+'.webp"'))
    assert.ok(xml.includes('<image:loc>https://www.arnite.me/screenshots/'+view.slug+'.webp</image:loc>'))
    assert.ok(html.includes('width="1440" height="1000"'))
  }
})
