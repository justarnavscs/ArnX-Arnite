import {expect,test} from '@playwright/test'
const actor={id:'10000000-0000-4000-8000-000000000001',email:'owner-fixture@example.test',aud:'authenticated'}
const enabled=process.env.ARNITE_TEST_DIRECTORY_READINESS_PROOF==='true'
async function session(page,role='owner',result=true){
 const calls=[]
 await page.route('https://arnite-test.example/**', route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname
  if(p.endsWith('/token'))return route.fulfill({json:{user:actor,access_token:'fixture-access-token',refresh_token:'fixture-refresh-token',expires_in:3600}})
  if(p.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
  if(p.endsWith('/arnite_profiles')&&u.searchParams.has('id'))return route.fulfill({json:{role,display_name:'Own fixture'}})
  if(p.endsWith('/arnite_profiles')){calls.push('raw-directory');return route.fulfill({json:[]})}
  if(p.endsWith('/arnite_staff_directory_page')){calls.push('page');return route.fulfill({status:403,json:{code:'42501'}})}
  if(p.endsWith('/arnite_staff_directory_ready')){
   calls.push('ready')
   return result==='mfa'?route.fulfill({status:428,json:{code:'PT428',message:'synthetic proof required'}}):route.fulfill({json:result})
  }
  return route.abort()
 })
 await page.goto('/signin')
 await page.getByLabel('Email',{exact:true}).fill(actor.email)
 await page.getByLabel('Password',{exact:true}).fill('Fixture-Password-123!')
 await page.getByRole('button',{name:'Log in',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
 return calls
}
for(const [result,message] of [[true,/Ready\. Your current signed Owner session passed/],['mfa',/Verify your authenticator on this account page/],[false,/Readiness could not be confirmed/]]){
 test('Owner own-account readiness proof '+result+' requests Boolean only',async({page})=>{
  test.skip(!enabled,'Dedicated readiness-proof build')
  const calls=await session(page,'owner',result)
  expect(calls).toEqual([])
  await page.getByRole('button',{name:'Check directory readiness'}).click()
  await expect(page.getByRole('region',{name:'Staff directory readiness proof'}).getByText(message)).toBeVisible()
  expect(calls).toEqual(['ready'])
 })
}
for(const role of ['co_owner','admin','managing_director','moderator','commenter','viewer']){
 test(role+' cannot expose Owner-only proof control',async({page})=>{
  test.skip(!enabled,'Dedicated readiness-proof build')
  const calls=await session(page,role)
  await expect(page.getByRole('button',{name:'Check directory readiness'})).toHaveCount(0)
  expect(calls).toEqual([])
 })
}
test('default-off Owner account does not load readiness or directory',async({page})=>{
 test.skip(enabled,'Default-off proof build')
 const calls=await session(page)
 await expect(page.getByRole('button',{name:'Check directory readiness'})).toHaveCount(0)
 expect(calls).toEqual([])
})
