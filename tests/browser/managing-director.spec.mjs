import {expect,test} from '@playwright/test'
const id='30000000-0000-4000-8000-000000000001'
const target='30000000-0000-4000-8000-000000000002'
const owner='30000000-0000-4000-8000-000000000003'
async function mock(page,role){
 const calls=[]
 const user={id,email:'fixture@example.invalid',aud:'authenticated',role:'authenticated'}
 await page.route('https://arnite-test.example/**',route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname
  if(p.endsWith('/settings'))return route.fulfill({json:{external:{}}})
  if(p.endsWith('/token'))return route.fulfill({json:{user,access_token:'fixture-access-token',refresh_token:'fixture-refresh',expires_in:3600}})
  if(p.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
  if(p.endsWith('/arnite_profiles'))return route.fulfill({json:u.searchParams.has('id')?{role,display_name:'Signed fixture'}:[
   {id,role,display_name:'Signed fixture',email:user.email,created_at:'2026-12-14T00:00:00Z'},
   {id:target,role:'admin',display_name:'Target Admin',email:'target@example.invalid',created_at:'2026-12-14T00:00:00Z'},
   {id:owner,role:'owner',display_name:'Protected Creator',email:'creator@example.invalid',created_at:'2026-12-14T00:00:00Z'}
  ]})
  if(p.endsWith('/arnite_set_managing_director')){calls.push(req.postDataJSON());return route.fulfill({status:428,json:{code:'PT428',message:'verify'}})}
  if(p.endsWith('/arnite_staff_promotion_status')){expect(req.postDataJSON()).toEqual({target,kind:'managing_director'});return route.fulfill({json:'eligible'})}
  if(p.endsWith('/arnite_owner_notification_activity'))return route.fulfill({json:[]})
  if(p.endsWith('/arnite_posts'))return route.fulfill({json:[]})
  if(p.endsWith('/arnite_site_versions'))return route.fulfill({json:[{stage:'draft',revision:1,content:{}},{stage:'published',revision:0,content:{}}]})
  return route.abort()
 })
 await page.goto('/signin')
 await page.getByLabel('Email',{exact:true}).fill(user.email)
 await page.getByLabel('Password',{exact:true}).fill('Synthetic-password-123!')
 await page.getByRole('button',{name:'Log in',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
 return calls
}
test('Managing Director editorial workspace excludes staff, role and security administration',async({page})=>{
 test.skip(process.env.ARNITE_TEST_MD_OFF === 'true','Enabled build checks')
 const calls=await mock(page,'managing_director')
 await expect(page.getByRole('heading',{name:'Managing Director workspace'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Blog editor'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Visual site editor'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Find comments to moderate'})).toBeVisible()
 await page.goto('/editor')
 await expect(page.getByRole('heading',{name:'Blog editor'})).toBeVisible()
 await expect(page.getByRole('checkbox',{name:'Publish on the blog'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Admin panel'})).toHaveCount(0)
 await page.goto('/site-editor')
 await expect(page.getByRole('heading',{name:'Visual site editor'})).toBeVisible()
 await expect(page.getByRole('button',{name:'Save private draft'})).toBeVisible()
 await expect(page.getByRole('button',{name:'Publish draft'})).toHaveCount(0)
 await expect(page.getByRole('link',{name:'Back to your account'})).toBeVisible()
 for(const path of ['/admin','/push-editor','/newsletter-admin']){
  await page.goto(path);await expect(page.getByRole('heading',{name:'Not authorised'})).toBeVisible()
 }
 expect(calls).toEqual([])
})
test('Owner only can assign MD with distinct confirmation and no false success',async({page})=>{
 test.skip(process.env.ARNITE_TEST_MD_OFF === 'true','Enabled build checks')
 const calls=await mock(page,'owner')
 await page.goto('/admin')
 await page.getByRole('button',{name:'Users',exact:true}).click()
 await page.getByRole('button',{name:'Manage Target Admin'}).click()
 const action=page.getByRole('button',{name:'Assign Managing Director'})
 await expect(action).toBeVisible()
 await action.click()
 await expect(page.getByText(/Verify a fresh owner authenticator/)).toBeVisible()
 expect(calls).toEqual([])
})
test('Co-owner cannot promote Managing Director and MD is not in ordinary role selector',async({page})=>{
 test.skip(process.env.ARNITE_TEST_MD_OFF === 'true','Enabled build checks')
 const calls=await mock(page,'co_owner')
 await page.goto('/admin')
 await page.getByRole('button',{name:'Users',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Admin panel'})).toBeVisible()
 await page.getByRole('button',{name:'Manage Target Admin'}).click()
 await expect(page.getByRole('button',{name:'Assign Managing Director'})).toHaveCount(0)
 await expect(page.getByRole('combobox',{name:'Role for Target Admin'}).getByRole('option',{name:'Managing Director'})).toHaveCount(0)
 expect(calls).toEqual([])
})

test('MD disabled build exposes neither operational tools nor promotion controls',async({page})=>{
 test.skip(process.env.ARNITE_TEST_MD_OFF !== 'true','Dedicated disabled-build test')
 const calls=await mock(page,'managing_director')
 await expect(page.getByRole('heading',{name:'Managing Director workspace'})).toHaveCount(0)
 for(const path of ['/admin','/editor','/site-editor','/push-editor','/newsletter-admin']){await page.goto(path);await expect(page.getByRole('heading',{name:'Not authorised'})).toBeVisible()}
 expect(calls).toEqual([])
})
