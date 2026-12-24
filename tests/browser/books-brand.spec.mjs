import { expect, test } from '@playwright/test'
import { bookPaths } from '../../src/lib/book-paths.mjs'

test('Books uses Arnite navy and ice, shared navigation, and responsive controls on the hub and each alias',async ({page})=>{
  test.setTimeout(120000)
  await page.goto('/books.html')
  const list=JSON.parse(await page.locator('script[type="application/ld+json"]').textContent()).mainEntity.itemListElement.map(x=>x.item)
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:850})
    await page.goto('/books.html')
    await expect(page.getByRole('heading',{level:1})).toHaveText('Books by Arnav Agarwal')
    await expect(page.locator('.books-current')).toHaveAttribute('aria-current','page')
    await expect(page.locator('.book-card')).toHaveCount(11)
    await expect(page.locator('.sitehead')).toHaveCSS('background-color',/rgba\(16, 45, 73, 0\.9[23]\d*\)/)
    if(width<850){
      await page.locator('summary[aria-label="Portfolio menu"]').click()
      await expect(page.locator('.book-nav-menu').getByRole('link',{name:'Projects'})).toBeVisible()
      await expect(page.locator('.book-nav-menu').getByRole('link',{name:'Projects'})).toHaveAttribute('href','/#projects')
      await page.locator('summary[aria-label="Portfolio menu"]').click()
      await expect(page.locator('.book-nav-menu')).not.toBeVisible()
    } else await expect(page.locator('.book-nav-links').getByRole('link',{name:'Projects'})).toBeVisible()
    await expect(page.locator('.book-card').first()).toHaveCSS('background-color','rgb(246, 249, 252)')
    await expect.poll(()=>page.locator('.book-card img').first().evaluate(e=>e.naturalWidth)).toBe(420)
    await test.info().attach('books-hub-'+width,{body:await page.screenshot(),contentType:'image/png'})
    for(const [i, item] of list.entries()){
      const alias='/b/'+(101+i)
      const result=await page.goto(alias)
      expect(result.status()).toBe(200)
      expect(new URL(page.url()).pathname).toBe(alias)
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href','https://www.arnite.me'+bookPaths[i])
      await expect(page.getByRole('heading',{level:1})).toHaveText(item.name)
      await expect(page.locator('.primary-retailer')).toHaveAttribute('href',item.sameAs)
      await expect(page.locator('.primary-retailer')).toHaveCSS('background-color','rgb(16, 45, 73)')
      await expect.poll(()=>page.locator('.book-cover').evaluate(e=>e.naturalWidth)).toBe(420)
      const dimensions=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,body:document.body.scrollWidth,document:document.documentElement.scrollWidth,nav:document.querySelector('.brand-bar').scrollWidth,navClient:document.querySelector('.brand-bar').clientWidth}))
      expect(dimensions.body,alias+' '+width).toBeLessThanOrEqual(dimensions.viewport)
      expect(dimensions.document,alias+' '+width).toBeLessThanOrEqual(dimensions.viewport)
      expect(dimensions.nav,alias+' '+width).toBeLessThanOrEqual(dimensions.navClient)
      expect((await page.locator('.primary-retailer').boundingBox()).height).toBeGreaterThanOrEqual(44)
      if(i===0 || i===10) await test.info().attach('books-'+(101+i)+'-'+width,{body:await page.screenshot(),contentType:'image/png'})
    }
  }
})
