import {expect,test} from '@playwright/test'
const actor={id:'10000000-0000-4000-8000-000000000001',email:'actor@example.test',aud:'authenticated'}
const members=[
 {id:'20000000-0000-4000-8000-000000000001',email:'old@example.test',role:'admin',display_name:'Old login',last_sign_in_at:'2026-12-01T12:00:00Z'},
 {id:'20000000-0000-4000-8000-000000000002',email:'new@example.test',role:'viewer',display_name:'New login',last_sign_in_at:'2026-12-25T12:00:00Z'},
 {id:'20000000-0000-4000-8000-000000000003',email:'never@example.test',role:'commenter',display_name:'Never login',last_sign_in_at:null}
]
async function login(page,role,ready=true){
 const calls=[]
 await page.route('https://arnite-test.example/**',route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname
  if(p.endsWith('/token')) return route.fulfill({json:{user:actor,access_token:'fixture-access-token',refresh_token:'fixture-refresh-token',expires_in:3600}})
  if(p.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
  if(p.endsWith('/arnite_profiles')&&u.searchParams.has('id'))return route.fulfill({json:{role,display_name:'Fixture'}})
  if(p.endsWith('/arnite_profiles')){calls.push('raw-directory');return route.fulfill({json:[]})}
  if(p.endsWith('/arnite_staff_directory_ready')){calls.push('ready');return ready?route.fulfill({json:true}):route.fulfill({status:428,json:{code:'PT428',message:'Verify session'}})}
  if(p.endsWith('/arnite_staff_directory_page')){
   const q=req.postDataJSON();calls.push(q)
   let rows=members.filter(r=>q.role_filter==='all'||r.role===q.role_filter)
   if(q.search_term)rows=rows.filter(r=>r[q.search_field==='email'?'email':'display_name'].toLowerCase().includes(q.search_term.toLowerCase()))
   if(q.sort_key==='newest')rows.sort((a,b)=>(b.last_sign_in_at||'').localeCompare(a.last_sign_in_at||''))
   return route.fulfill({json:rows.slice(q.page_offset,q.page_offset+q.page_limit)})
  }
  return route.abort()
 })
 await page.goto('/signin')
 await page.getByLabel('Email',{exact:true}).fill(actor.email)
 await page.getByLabel('Password',{exact:true}).fill('Fixture-Password-123!')
 await page.getByRole('button',{name:'Log in',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
 if(role==='managing_director')await expect(page.getByRole('link',{name:'Admin panel · user directory'})).toBeVisible()
 await page.goto('/admin')
 return calls
}
for(const role of ['owner','co_owner','admin','managing_director']){
 test(role+' protected full directory projection and true sign-in date',async({page})=>{
  test.skip(process.env.ARNITE_TEST_STAFF_DIRECTORY!=='true','Dedicated enabled build')
  const calls=await login(page,role)
  await page.getByRole('button',{name:'Users',exact:true}).click()
  const table=page.getByRole('table')
  await expect(table.getByRole('row')).toHaveCount(4)
  await expect(table.getByRole('columnheader',{name:'Last sign-in'})).toBeVisible()
  await expect(table.getByRole('row').nth(1)).toContainText('New login')
  await expect(table.getByRole('row').nth(3)).toContainText('Never signed in')
  if(role==='managing_director'){
   await expect(page.getByRole('button',{name:/^Manage /})).toHaveCount(0)
   await expect(page.getByRole('link',{name:'Browser notification sender'})).toHaveCount(0)
  }
  await page.getByLabel('Search field').selectOption('email')
  await page.getByLabel('Search users').fill('old@')
  await expect(table.getByRole('row')).toHaveCount(2)
  await expect(table.getByText('Old login')).toBeVisible()
  expect(calls).not.toContain('raw-directory')
 })
}
for(const role of ['viewer','commenter','moderator']){
 test(role+' denied directory before data request',async({page})=>{
  test.skip(process.env.ARNITE_TEST_STAFF_DIRECTORY!=='true','Dedicated enabled build')
  const calls=await login(page,role)
  await expect(page.getByRole('heading',{name:'Not authorised'})).toBeVisible()
  expect(calls).toEqual([])
 })
}
test('unverified Co-owner session fails closed rather than reporting own row as directory',async({page})=>{
 test.skip(process.env.ARNITE_TEST_STAFF_DIRECTORY!=='true','Dedicated enabled build')
 const calls=await login(page,'co_owner',false)
 await page.getByRole('button',{name:'Users',exact:true}).click()
 await expect(page.getByText(/Verify your authenticator in/)).toBeVisible()
 await expect(page.getByRole('table').getByText('Old login')).toHaveCount(0)
 expect(calls.length).toBeGreaterThan(0)
 expect(calls.every(call=>call==='ready')).toBe(true)
})
