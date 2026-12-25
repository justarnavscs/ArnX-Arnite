import {expect,test} from '@playwright/test'
test.skip(process.env.ARNITE_TEST_COOWNER_OPERATIONS !== 'true','Separate opt-in parity fixture')
const id='30000000-0000-4000-8000-000000000001'
const owner='30000000-0000-4000-8000-000000000002'
test('opt-in Co-owner sees aggregate analytics and reviewed publication but not Owner-only controls',async({page})=>{
 const calls=[]
 const user={id,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated'}
 const draft={stage:'draft',revision:4,content:{'the-studio-arnx':'Reviewed fixture'}}
 const live={stage:'published',revision:3,content:{}}
 await page.route('https://arnite-test.example/**',route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname
  if(p.endsWith('/settings'))return route.fulfill({json:{external:{}}})
  if(p.endsWith('/token'))return route.fulfill({json:{user,access_token:'fixture-access-token',refresh_token:'fixture-refresh',expires_in:3600}})
  if(p.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
  if(p.endsWith('/arnite_profiles'))return route.fulfill({json:u.searchParams.has('id')?{role:'co_owner',display_name:'Signed fixture'}:[
   {id,role:'co_owner',display_name:'Signed fixture',email:user.email,created_at:'2026-12-14T00:00:00Z'},
   {id:owner,role:'owner',display_name:'Protected Creator',email:'owner@example.invalid',created_at:'2026-12-14T00:00:00Z'}
  ]})
  if(p.endsWith('/arnite_coowner_traffic_snapshot')){calls.push('traffic');return route.fulfill({json:{enabled:true,window_days:7,environment:'production',observed_at:new Date().toISOString(),pageviews:12,visitors:4}})}
  if(p.endsWith('/arnite_coowner_publish_site_draft')){calls.push(req.postDataJSON());return route.fulfill({status:428,json:{code:'PT428',message:'Fresh authenticator'}})}
  if(p.endsWith('/arnite_posts'))return route.fulfill({json:[]})
  if(p.endsWith('/arnite_site_versions'))return route.fulfill({json:[draft,live]})
  return route.abort()
 })
 await page.goto('/signin')
 await page.getByLabel('Email',{exact:true}).fill(user.email)
 await page.getByLabel('Password',{exact:true}).fill('Synthetic-password-123!')
 await page.getByRole('button',{name:'Log in',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
 await page.goto('/admin')
 await expect(page.getByRole('heading',{name:'Website traffic'})).toBeVisible()
 await expect(page.getByRole('region',{name:'Website traffic analytics'}).getByText('12',{exact:true})).toBeVisible()
 await expect(page.getByRole('link',{name:'Open official analytics'})).toHaveCount(0)
 await expect(page.getByRole('link',{name:'Browser notification sender'})).toHaveCount(0)
 await expect(page.getByRole('combobox',{name:'Role for Protected Creator'})).toHaveCount(0)
 await page.goto('/site-editor')
 const publish=page.getByRole('button',{name:'Publish draft'})
 await expect(publish).toBeEnabled()
 page.once('dialog',dialog=>dialog.accept())
 await publish.click()
 await expect(page.getByText('Verify a fresh authenticator in Your account, then review and publish again.')).toBeVisible()
 await expect(page.getByText(/Published\. Visitors/)).toHaveCount(0)
 expect(calls).toContainEqual({expected_draft:4,expected_live:3})
 await page.goto('/push-editor')
 await expect(page.getByRole('heading',{name:'Not authorised'})).toBeVisible()
})
