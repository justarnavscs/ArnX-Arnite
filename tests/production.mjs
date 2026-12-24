import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const config = JSON.parse(await readFile('vercel.json', 'utf8'))
const server = await preview({preview:{host:'127.0.0.1',port:4198,strictPort:true}})
server.httpServer.prependListener('request', (req, res) => {
  const url = new URL(req.url,'http://localhost')
  for (const {source,headers} of config.headers) {
    if (new RegExp('^'+source+'$').test(url.pathname)) {
      for (const {key,value} of headers) res.setHeader(key,value)
    }
  }
})
const browser = await chromium.launch({ executablePath:process.env.ARNITE_CHROMIUM_PATH || undefined })
try {
  const baseURL = 'http://127.0.0.1:4198'
  const context = await browser.newContext({baseURL})
  const page = await context.newPage()
  const errors = []
  page.on('pageerror',err => errors.push(err.message))
  page.on('console',msg => { if (/Content.Security.Policy|Refused to|integrity/i.test(msg.text())) errors.push(msg.text()) })
  await page.goto('/')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout:12000})
  await page.getByRole('button',{name:'Next feature'}).click()
  assert.match(await page.locator('.spotlight').innerText(), /JARVIS/)
  const apk = await context.request.get('/downloads/Arnite.apk')
  assert.equal(apk.headers()['content-type'],'application/vnd.android.package-archive')
  assert.equal(createHash('sha256').update(await apk.body()).digest('hex'), (await readFile('public/downloads/Arnite.apk.sha256','utf8')).split(' ')[0])
  for (const path of ['/settings','/install','/privacy','/terms','/projects/jarvis.html']) {
    await page.goto(path)
    await page.locator('h1').first().waitFor()
  }
  const crawler = await browser.newContext({baseURL, javaScriptEnabled:false})
  try {
    const plain = await crawler.newPage()
    await plain.goto('/')
    await plain.getByRole('link',{name:'Books by Arnav Agarwal',exact:true}).click()
    assert.equal(new URL(plain.url()).pathname,'/books.html')
    assert.equal(await plain.getByRole('heading',{level:1}).textContent(),'Books by Arnav Agarwal')
    assert.equal(await plain.locator('link[rel="canonical"]').getAttribute('href'),'https://www.arnite.me/books.html')
    const list = plain.locator('main li h3 a')
    const catalog = JSON.parse(await plain.locator('script[type="application/ld+json"]').textContent())
    const published = await list.evaluateAll(items => items.map(a => [a.textContent,a.href]))
    assert.equal(published.length,11)
    assert.deepEqual(published,catalog.mainEntity.itemListElement.map(({item})=>[item.name,item.url.replace('https://www.arnite.me',baseURL)]))
    for (const {item} of catalog.mainEntity.itemListElement) {
      const response = await plain.goto(item.url.replace('https://www.arnite.me',baseURL))
      assert.equal(response.status(),200)
      assert.equal(await plain.getByRole('heading',{level:1}).textContent(),item.name)
      assert.equal(await plain.locator('link[rel="canonical"]').getAttribute('href'),item.url)
      assert.equal(await plain.getByRole('link',{name:item['@type']==='Audiobook'?'Listen on Google Play':'View on Google Play Books'}).getAttribute('href'),item.sameAs)
    }
  } finally {
    await crawler.close()
  }
  const paths = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async k =>
    (await (await caches.open(k)).keys()).map(r=>new URL(r.url).pathname)))).flat())
  assert(paths.includes('/') && paths.some(p=>p.endsWith('.js')) && paths.every(p => p === '/' || /^\/(assets\/|icons\/|manifest\.|alpine\.|favicon-)/.test(p)))
  await context.setOffline(true)
  await page.goto('/')
  await page.getByRole('button',{name:'Next feature'}).click()
  assert.match(await page.locator('.spotlight').innerText(), /JARVIS/)
  assert.deepEqual(errors,[])
  console.log('Verified hydration, navigation, security headers, APK digest and offline shell')
} finally {
  await browser.close()
  await server.close()
}
