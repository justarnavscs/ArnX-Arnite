import { expect, test } from '@playwright/test'

const TOKEN = 'a'.repeat(64)
const MANAGE = 'f'.repeat(101)
const POST = {id:'e0ce38ab-3b23-4eba-9fc8-344dd6f3eab0',title:'Published fixture',summary:'An article',published:true}

test('guest opt-in and withdrawal work without an account, and confirm requires a click',async({page})=>{
  const actions=[]
  await page.setViewportSize({width:390,height:844})
  await page.route('https://arnite-test.example/**',route=>{
    if(route.request().url().includes('/arnite_posts'))return route.fulfill({json:[POST]})
    return route.abort()
  })
  await page.route('**/api/newsletter',route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{available:true}})
    const action=route.request().postDataJSON()
    actions.push(action)
    if(action.action==='subscribe')return route.fulfill({status:202,json:{submitted:true}})
    if(action.action==='confirm')return route.fulfill({json:{newsletter:true,post_alerts:false,manage_token:MANAGE}})
    if(action.action==='preferences')return route.fulfill({json:{newsletter:true,post_alerts:false}})
    if(action.action==='withdraw')return route.fulfill({json:{newsletter:false,post_alerts:false}})
    return route.abort()
  })
  await page.goto('/blog')
  const newsletter=page.getByRole('checkbox',{name:'Studio ArnX newsletter'})
  const alerts=page.getByRole('checkbox',{name:'New-post email alerts'})
  await expect(newsletter).not.toBeChecked()
  await expect(alerts).not.toBeChecked()
  await expect(page.getByRole('button',{name:'Send me a confirmation link'})).toBeDisabled()
  await newsletter.check()
  await page.getByLabel('Email address').fill('reader@example.test')
  await page.getByRole('button',{name:'Send me a confirmation link'}).click()
  await expect(page.getByRole('status')).toContainText('Check your inbox')
  expect(actions).toEqual([{action:'subscribe',email:'reader@example.test',newsletter:true,post_alerts:false}])
  await page.goto('/notifications#confirm='+TOKEN)
  await expect(page.getByRole('button',{name:'Confirm my choices'})).toBeVisible()
  await expect(page).toHaveURL('/notifications')
  expect(actions).toHaveLength(1)
  await page.getByRole('button',{name:'Confirm my choices'}).click()
  await expect(page.getByText('Studio ArnX newsletter: On')).toBeVisible()
  await page.getByRole('button',{name:'Stop newsletters'}).click()
  await expect(page.getByText('Studio ArnX newsletter: Off')).toBeVisible()
  expect(actions.at(-1)).toEqual({action:'withdraw',token:MANAGE,stop_newsletter:true,stop_alerts:false})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('disabled provider never offers a signup or pretends to submit',async({page})=>{
  await page.route('https://arnite-test.example/**',route=>route.fulfill({json:[]}))
  await page.route('**/api/newsletter',route=>route.fulfill({json:{available:false}}))
  await page.goto('/blog')
  await expect(page.getByText('Email subscriptions are not open yet.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Send me a confirmation link'})).toHaveCount(0)
})

test('owner must preview exact text, confirm audience, and explicitly approve a batch',async({page})=>{
  const owner={id:'877740da-be01-4a41-92db-629755971112',email:'owner@example.test',aud:'authenticated'}
  const actions=[]
  await page.route('https://arnite-test.example/**',route=>{
    const path=new URL(route.request().url()).pathname
    if(path.endsWith('/token'))return route.fulfill({json:{user:owner,access_token:'test-access-token',refresh_token:'test-refresh-token',expires_in:3600}})
    if(path.endsWith('/arnite_account_acknowledgments'))return route.fulfill({json:[{policy_version:'2026-12-14'}]})
    if(path.endsWith('/arnite_profiles'))return route.fulfill({json:{role:'owner',display_name:'Test owner'}})
    if(path.endsWith('/arnite_posts'))return route.fulfill({json:[POST]})
    return route.abort()
  })
  await page.route('**/api/newsletter',route=>{
    expect(route.request().headers().authorization).toBe('Bearer test-access-token')
    const action=route.request().postDataJSON()
    actions.push(action)
    if(action.action==='campaigns')return route.fulfill({json:{available:true,campaigns:[]}})
    const preview={id:POST.id,subject:action.subject||'Preview test',text:'Preview body\nTest Postal Address\n[recipient-specific link]',sender:'Studio <studio@example.test>',total:1}
    if(action.action==='prepare')return route.fulfill({json:preview})
    if(action.action==='send')return route.fulfill({json:{...preview,approved_at:'now',pending:0,accepted:1,skipped:0,failed:0}})
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(owner.email)
  await page.getByLabel('Password',{exact:true}).fill('Password-test!')
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  await page.goto('/newsletter-admin')
  await page.getByLabel('Subject',{exact:true}).fill('Preview test')
  await page.getByLabel('Plain-text message').fill('Preview body')
  await page.getByRole('button',{name:'Preview message and audience'}).click()
  await expect(page.getByText('1',{exact:true})).toBeVisible()
  await expect(page.getByText('Test Postal Address',{exact:false})).toBeVisible()
  await expect(page.getByRole('button',{name:'Approve and send first batch'})).toBeDisabled()
  expect(actions.filter(a=>a.action!=='campaigns').map(a=>a.action)).toEqual(['prepare'])
  await page.getByRole('checkbox',{name:/I approve/}).check()
  await page.getByRole('button',{name:'Approve and send first batch'}).click()
  await expect(page.getByText(/Accepted by provider: 1/)).toBeVisible()
  expect(actions.at(-1)).toEqual({action:'send',campaign_id:POST.id,approval:true})
})
