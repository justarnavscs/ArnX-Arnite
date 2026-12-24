import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { sitemapDocument } from '../../api/sitemap.mjs'

const config=JSON.parse(await readFile(new URL('../../vercel.json',import.meta.url),'utf8'))
const coverInfo=JSON.parse(await readFile(new URL('../../docs/rollouts/arnite-book-cover-provenance.json',import.meta.url),'utf8'))
const paths=coverInfo.covers

test('all short links rewrite internally to exact canonical books; no duplicate sitemap entries',()=>{
  expect(paths).toHaveLength(11)
  expect(paths.map(x=>x.shortPath)).toEqual(Array.from({length:11},(_,i)=>'/b/'+(101+i)))
  const xml=sitemapDocument([])
  for (const item of paths) {
    const destination=new URL(item.canonical).pathname
    expect(config.rewrites.find(r=>r.source===item.shortPath)?.destination).toBe(destination)
    expect(xml).toContain('<loc>'+item.canonical+'</loc>')
    expect(xml).not.toContain('<loc>https://www.arnite.me'+item.shortPath+'</loc>')
    expect(item.bytes).toBeLessThan(80000)
  }
  expect(paths.reduce((sum,x)=>sum+x.bytes,0)).toBeLessThan(460000)
})

test('320px menu opens the dedicated shelf; keyboard next and swipe remain contained',async ({ browser })=>{
  const context=await browser.newContext({baseURL:'http://127.0.0.1:4173',viewport:{width:320,height:760},isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  const page=await context.newPage()
  await page.goto('/')
  const skip=page.getByRole('button',{name:/skip/i})
  await skip.waitFor({state:'visible',timeout:2800}).catch(()=>{})
  await skip.click({timeout:1200}).catch(()=>{})
  await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
  await page.getByRole('button',{name:'Open navigation'}).click()
  await expect(page.getByRole('navigation',{name:'Portfolio'}).getByRole('link',{name:'Books',exact:true})).toHaveAttribute('href','/books.html')
  await expect(page.locator('#books')).toHaveCount(0)
  await page.getByRole('navigation',{name:'Portfolio'}).getByRole('link',{name:'Books',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Books by Arnav Agarwal'})).toBeVisible()
  const shelf=page.locator('.book-grid')
  expect(await shelf.evaluate(e=>e.scrollWidth>e.clientWidth && e.getBoundingClientRect().right<=innerWidth)).toBe(true)
  const geometry=()=>page.evaluate(()=>({inner:innerWidth,documentWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,body:document.body.scrollWidth,shelf:document.querySelector('.book-grid').getBoundingClientRect().width,rootScroll:scrollX}))
  const before=await geometry()
  expect(before.inner,JSON.stringify(before)).toBe(320)
  expect(before.documentWidth,JSON.stringify(before)).toBeLessThanOrEqual(before.clientWidth)
  const first=page.locator('#book-1'), second=page.locator('#book-2')
  await expect(first.locator('img')).toHaveAttribute('width','420')
  await expect.poll(()=>first.locator('img').evaluate(e=>e.naturalWidth)).toBe(420)
  await first.getByRole('link',{name:'Next book'}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>shelf.evaluate(e=>e.scrollLeft)).toBeGreaterThan(220)
  await expect(second.getByRole('link',{name:/Google Play Books/})).toBeVisible()
  await second.locator('.book-art').evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}))
  const card=await second.locator('.book-art').boundingBox()
  const client=await context.newCDPSession(page)
  expect(card).not.toBeNull()
  expect(card.y+60).toBeLessThan(760)
  {
    const y=Math.round(Math.min(card.y+card.height/2,700)),x=260
    // Confirm gesture begins on the actual cover, not a sticky header/overlay.
    expect(await page.evaluate(({x,y})=>Boolean(document.elementFromPoint(x,y)?.closest('#book-2 .book-art')),{x,y})).toBe(true)
    await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
    for(const move of [210,160,110,55]) await client.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:move,y}]})
    await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await expect.poll(()=>shelf.evaluate(e=>e.scrollLeft)).toBeGreaterThan(450)
  }
  const viewport=await geometry()
  expect(viewport.inner,JSON.stringify(viewport)).toBe(320)
  expect(viewport.clientWidth,JSON.stringify(viewport)).toBe(320)
  expect(viewport.documentWidth,JSON.stringify(viewport)).toBeLessThanOrEqual(320)
  expect(viewport.body,JSON.stringify(viewport)).toBeLessThanOrEqual(320)
  expect(viewport.rootScroll).toBe(0)
  await test.info().attach('bookshop-mobile',{body:await page.screenshot(),contentType:'image/png'})
  await context.close()
})

test('desktop shelf displays real covers in two columns with accessible direct Play links',async ({page})=>{
  await page.setViewportSize({width:1280,height:900})
  await page.goto('/books.html')
  const cards=page.locator('.book-card')
  await expect(cards).toHaveCount(11)
  const a=await cards.nth(0).boundingBox(),b=await cards.nth(1).boundingBox()
  expect(b.x).toBeGreaterThan(a.x)
  expect(Math.abs(b.y-a.y)).toBeLessThan(2)
  for(const card of await cards.all()){
    const cover=card.locator('img')
    await cover.scrollIntoViewIfNeeded()
    await expect.poll(()=>cover.evaluate(e=>e.naturalWidth)).toBe(420)
    await expect(card.getByRole('link',{name:/Google Play Books|Listen on Google Play/})).toHaveAttribute('href',/^https:\/\/play\.google\.com\/store\/(?:books|audiobooks)\/details\//)
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await page.goto('/books.html')
  await test.info().attach('bookshop-desktop',{body:await page.screenshot(),contentType:'image/png'})
})
