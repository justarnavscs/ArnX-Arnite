import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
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
    assert.ok(html.includes('width="'+view.width+'" height="'+view.height+'"'))
  }
})

test('committed gallery and sitemap match the reviewed native-resolution WebP assets', async () => {
  assert.equal(await readFile('public/screenshots.html','utf8'),galleryHtml())
  assert.equal(await readFile('public/sitemap-images.xml','utf8'),imageSitemap())
  assert.match(await readFile('public/robots.txt','utf8'),/Sitemap: https:\/\/www\.arnite\.me\/sitemap-images\.xml/)
  assert.match(await readFile('src/Portfolio.jsx','utf8'),/href="\/screenshots\.html"/)
  let total=0
  for (const view of views) {
    const bytes=await readFile('public/screenshots/'+view.slug+'.webp')
    const metadata=await sharp(bytes).metadata()
    assert.equal(metadata.format,'webp')
    assert.equal(metadata.width,view.width)
    assert.equal(metadata.height,view.height)
    assert.ok(bytes.length>0 && bytes.length<350_000)
    assert.equal(metadata.hasAlpha,false)
    total+=bytes.length
  }
  assert.ok(total<1_250_000)
})
