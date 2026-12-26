import { expect,test } from '@playwright/test'
test.skip(process.env.ARNITE_TEST_TRAFFIC_SNAPSHOT !== 'true', 'Dedicated feature-enabled snapshot test')
const id='31000000-0000-4000-8000-000000000001'
const base={enabled:true,window_days:7,environment:'production',observed_at:new Date().toISOString(),pageviews:1234,visitors:56}
async function mock(page,role,trafficResponses){
  let reads=0
  const user={id,email:'owner-fixture@example.invalid',aud:'authenticated',role:'authenticated'}
  await page.route('https://arnite-test.example/**',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname
    if(path.endsWith('/settings'))return route.fulfill({json:{external:{}}})
    if(path.endsWith('/token'))return route.fulfill({json:{user,access_token:'fixture-access-token',refresh_token:'fixture-refresh',expires_in:3600}})
    if(path.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
    if(path.endsWith('/arnite_profiles'))return route.fulfill({json:url.searchParams.has('id')?{role,display_name:'Signed fixture'}:[{id,role,display_name:'Signed fixture',email:user.email,created_at:'2026-12-14T00:00:00Z'}]})
    if(path.endsWith('/arnite_owner_traffic_snapshot')){
      const response=trafficResponses[Math.min(reads++,trafficResponses.length-1)]
      return route.fulfill({status:response?.status||200,json:response?.data??{enabled:false}})
    }
    if(path.endsWith('/arnite_owner_notification_activity'))return route.fulfill({json:[]})
    if(path.endsWith('/arnite_posts'))return route.fulfill({json:[]})
    if(path.endsWith('/arnite_site_versions'))return route.fulfill({json:[{stage:'draft',revision:1,content:{}},{stage:'published',revision:0,content:{}}]})
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(user.email)
  await page.getByLabel('Password',{exact:true}).fill('Synthetic-password-123!')
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  return ()=>reads
}
test('owner sees real-zero, exact counts, stale period, empty, malformed and auth verification states, not fake live metrics',async({page})=>{
  await page.setViewportSize({width:320,height:750})
  const count=await mock(page,'owner',[
    {data:{...base,pageviews:0,visitors:0}},
    {data:base},
    {data:{...base,observed_at:new Date(Date.now()-31*60*60*1000).toISOString()}},
    {data:{...base,observed_at:null,pageviews:null,visitors:null}},
    {data:{...base,pageviews:-1}},
    {status:428,data:{code:'PT428',message:'verify'}},
  ])
  await page.goto('/admin')
  await page.getByRole('button',{name:'Website traffic',exact:true}).click()
  const panel=page.getByRole('region',{name:'Website traffic analytics'})
  await expect(panel).toBeVisible()
  await expect(panel.getByText('0',{exact:true})).toHaveCount(2)
  await expect(panel.getByText(/Periodic verified snapshot/i)).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
  const refresh=panel.getByRole('button',{name:'Refresh report'})
  await refresh.click()
  await expect(panel.getByText('1,234',{exact:true})).toBeVisible()
  await expect(panel.getByText('56',{exact:true})).toBeVisible()
  await refresh.click()
  await expect(panel.getByText(/older than 30 hours/i)).toBeVisible()
  await refresh.click()
  await expect(panel.getByText(/No verified report yet/)).toBeVisible()
  await refresh.click()
  await expect(panel.getByText(/No traffic totals have been assumed/)).toBeVisible()
  await refresh.click()
  await expect(panel.getByText(/Verify your authenticator/)).toBeVisible()
  expect(count()).toBe(6)
})
for(const role of ['admin','co_owner'])test('traffic snapshot not visible or requested by '+role,async({page})=>{
  const count=await mock(page,role,[{data:base}])
  await page.goto('/admin')
  await expect(page.getByRole('heading',{name:'Admin panel'})).toBeVisible()
  await expect(page.getByRole('region',{name:'Website traffic analytics'})).toHaveCount(0)
  expect(count()).toBe(0)
})
