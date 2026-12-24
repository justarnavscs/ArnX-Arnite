import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { analyticsDocuments, insertPublicAnalytics } from '../../scripts/public-analytics.mjs'
import { bookPaths } from '../../src/lib/book-paths.mjs'
const origin = 'https://www.arnite.me'
const loader = await readFile(new URL('../../public/analytics/reader.js', import.meta.url), 'utf8')
const fixtureProvider = `
 window.filteredEvents = []
 window.filter = window.vaq.find(item => item[0] === 'beforeSend')[1]
 window.filteredEvents.push(window.filter({ type: 'pageview', url: location.href,
   unexpectedAccountId: 'fixture-only' }))
`
async function mockReading(page, path, { canonical = path, optIn = true, gpc = false, dnt = false, referrer = '', denyStorage = false } = {}) {
  let providerRequests = 0
  await page.addInitScript(({ optIn, gpc, dnt, referrer, denyStorage }) => {
    if (denyStorage) Object.defineProperty(window,'localStorage',{get(){throw new Error('disabled')}})
    else localStorage.setItem('arnite.display.v1',JSON.stringify({ analytics:optIn }))
    Object.defineProperty(navigator,'globalPrivacyControl',{value:gpc})
    Object.defineProperty(navigator,'doNotTrack',{value:dnt?'1':'0'})
    Object.defineProperty(document,'referrer',{value:referrer})
  }, { optIn,gpc,dnt,referrer,denyStorage })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if(url.origin !== origin) return route.abort()
    if(url.pathname === '/analytics/reader.js') return route.fulfill({ contentType:'text/javascript',body:loader })
    if(url.pathname === '/_vercel/insights/script.js') {
      providerRequests++
      return route.fulfill({ contentType:'text/javascript',body:fixtureProvider })
    }
    if(route.request().isNavigationRequest()) return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html><head>' +
      (canonical === null ? '' : '<link rel="canonical" href="'+origin+canonical+'">') +
      '<script defer src="/analytics/reader.js"></script></head><body>Public reader fixture</body></html>'})
    return route.abort()
  })
  await page.goto(origin+path)
  return () => providerRequests
}
test('analytics build injection is production-only and never includes private documents', async () => {
  const markup='<html><head></head><body></body></html>'
  const env={VERCEL_ENV:'production',VITE_ARNITE_WEB_ANALYTICS_ENABLED:'true'}
  expect(analyticsDocuments).toEqual(['index.html','blog.html','books.html',...bookPaths.map(p=>p.slice(1))])
  for(const file of analyticsDocuments) {
    const output=insertPublicAnalytics(markup,file,loader,env)
    expect(output).toContain('src="/analytics/reader.js"')
    expect(output).toContain('integrity="sha384-'+createHash('sha384').update(loader).digest('base64')+'"')
    expect(insertPublicAnalytics(markup,file,loader,{...env,VERCEL_ENV:'preview'})).toBe(markup)
    expect(insertPublicAnalytics(markup,file,loader,{...env,VITE_ARNITE_WEB_ANALYTICS_ENABLED:'false'})).toBe(markup)
  }
  for(const file of ['auth.html','settings.html','admin.html','reset.html','privacy.html','terms.html','books/unpublished.html'])
    expect(insertPublicAnalytics(markup,file,loader,env)).toBe(markup)
})
for(const {path,canonical,reported} of [
  {path:'/',canonical:'/',reported:'/'},
  {path:'/blog',canonical:'/blog',reported:'/blog'},
  {path:'/blog/12345678-abcd-abcd-abcd-123456789abc',canonical:'/blog/12345678-abcd-abcd-abcd-123456789abc',reported:'/blog/article'},
  {path:'/books.html',canonical:'/books.html',reported:'/books.html'},
  {path:'/b/111',canonical:bookPaths[10],reported:bookPaths[10]},
]) test('one anonymous view for '+path, async ({page})=>{
  const requests=await mockReading(page,path,{canonical})
  await expect.poll(()=>requests()).toBe(1)
  await expect.poll(()=>page.evaluate(()=>window.filteredEvents)).toEqual([{type:'pageview',url:origin+reported}])
  expect(await page.evaluate(()=>{
    history.pushState(null,'','/admin')
    return window.filter({type:'pageview',url:location.href})
  })).toBeNull()
})
for(const {path,options,label} of [
  {path:'/',options:{optIn:false},label:'no consent'},
  {path:'/',options:{gpc:true},label:'GPC enabled'},
  {path:'/',options:{dnt:true},label:'DNT enabled'},
  {path:'/',options:{denyStorage:true},label:'unavailable browser storage'},
  {path:'/',options:{referrer:'https://example.invalid/private-name?secret=fixture'},label:'untrusted referrer path'},
  {path:'/admin',options:{},label:'admin page'},
  {path:'/signin',options:{},label:'sign-in page'},
  {path:'/reset',options:{},label:'reset page'},
  {path:'/account',options:{},label:'account page'},
  {path:'/editor',options:{},label:'editor page'},
  {path:'/unknown',options:{},label:'unrecognized route'},
  {path:'/?access_token=fixture',options:{canonical:'/'},label:'query parameter'},
  {path:'/#private-fixture',options:{canonical:'/'},label:'URL fragment'},
  {path:'/blog',options:{canonical:null},label:'blog error shell without public canonical'},
]) test('no provider request: '+label, async({page})=>{
  const requests=await mockReading(page,path,options)
  // Deferred loader has executed at load; it must not append any provider tag.
  expect(await page.locator('script[data-arnite-web-analytics]').count()).toBe(0)
  expect(requests()).toBe(0)
})
test('privacy preference is optional, persists and survives appearance reset', async({page})=>{
  await page.route('https://**',route=>route.abort())
  await page.goto('/settings')
  const control=page.getByRole('switch',{name:'Share anonymous traffic analytics'})
  await expect(control).not.toBeChecked()
  await control.click()
  await page.reload()
  await expect(control).toBeChecked()
  await page.getByRole('button',{name:'Reset appearance'}).click()
  await expect(control).toBeChecked()
  await control.click()
  await page.reload()
  await expect(control).not.toBeChecked()
})
