import {expect,test} from '@playwright/test'

for(const viewport of [{width:320,height:720},{width:1366,height:900}]){
 test('Selected Work uses authentic previews and accessible direct actions at '+viewport.width+'px',async({page})=>{
  await page.setViewportSize(viewport)
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.goto('/')
  const skip=page.getByRole('button',{name:'Skip',exact:true})
  await skip.click({timeout:1500}).catch(()=>{})
  await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
  const work=page.getByRole('region',{name:/selected work/i})
  await work.scrollIntoViewIfNeeded()
  const shopx=work.locator('#shopx-trp')
  await expect(work.locator('article')).toHaveCount(1)
  await expect(page.locator('a[href="/projects/jarvis.html"]')).toHaveCount(0)
  await expect(page.locator('a[href="https://arnx.me"]')).toHaveCount(0)
  await expect(shopx.getByRole('link',{name:'Open Solo web app',exact:true})).toHaveAttribute('href','https://shopx-trp.vercel.app/')
  await expect(shopx.getByRole('link',{name:'Watch the offline checkout demo',exact:true})).toHaveAttribute('href','/videos/shopx-trp.html')
  await expect(shopx.getByRole('link',{name:'View ShopX TRP on GitHub',exact:true})).toHaveAttribute('href','https://github.com/justarnavscs/ShopX-TRP#choose-your-edition')
  await expect(shopx.getByText('Offline checkout walkthrough · sample data')).toBeVisible()
  for(const [card,path,width,height] of [[shopx,'/videos/shopx-trp-solo-thumbnail.jpg',1280,720]]){
   const img=card.getByRole('img')
   await img.scrollIntoViewIfNeeded()
   await expect(img).toHaveAttribute('src',path)
   await expect(img).toHaveAttribute('loading','lazy')
   await expect.poll(()=>img.evaluate(el=>[el.naturalWidth,el.naturalHeight])).toEqual([width,height])
   const box=await card.boundingBox()
   expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(viewport.width+1)
   for(const link of await card.getByRole('link').all()) {
    const size=await link.boundingBox();expect(size.height).toBeGreaterThanOrEqual(44);expect(size.x+size.width).toBeLessThanOrEqual(viewport.width+1)
   }
  }
  const first=shopx.getByRole('link',{name:'Open Solo web app',exact:true})
  await first.focus();await expect(first).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(shopx.getByRole('link',{name:'Watch the offline checkout demo',exact:true})).toBeFocused()
 })
}
