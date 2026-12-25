import { expect,test } from '@playwright/test'
const ID='67e5bb43-c6fa-4719-9d71-31f78680451f'
const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNMmXaCgYGBiYGBgYGBAQAU3gHGhQQGWwAAAABJRU5ErkJggg=='
const webp='UklGRroAAABXRUJQVlA4IK4AAAAwEQCdASoAAQABPm02mUmkIyKhICgAgA2JaW7hdrEe3AAAHf5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2ThQAD+/jSf//O1sMQVL//62vbeGFAAAAAAAAAAAAA='
async function mock(page, initial={image:null}, role='commenter', failureStatus=0, failReplace=null) {
  const calls=[]
  let current=initial
  const user={id:ID,email:'avatar-fixture@example.test',aud:'authenticated',app_metadata:{},user_metadata:{}}
  await page.route('https://arnite-test.example/**', route=>{
    const url=new URL(route.request().url())
    if(url.pathname.endsWith('/token')) return route.fulfill({json:{user,access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600}})
    if(url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({json:[{policy_version:'2026-12-14'}]})
    if(url.pathname.endsWith('/arnite_profiles')) return route.fulfill({json:{role,display_name:'Avatar fixture'}})
    return route.fulfill({json:[]})
  })
  await page.route('**/api/avatar',route=>{
    const request=route.request(), payload=request.postDataJSON()
    expect(request.method()).toBe('POST')
    expect(request.headers().authorization).toBe('Bearer fixture-access')
    calls.push(payload)
    if(failureStatus) return route.fulfill({status:failureStatus,json:{error:'private-provider-sentinel'}})
    if(failReplace && payload.action==='replace') return route.fulfill({status:failReplace.status,json:{error:'private-provider-sentinel',reason:failReplace.reason}})
    if(payload.action==='replace') current={image:webp}
    if(payload.action==='remove') current={image:null}
    return route.fulfill({json:current})
  })
  return calls
}
async function signIn(page){
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill('avatar-fixture@example.test')
  await page.getByLabel('Password',{exact:true}).fill('Test-password-123!')
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
}
const pilot=process.env.ARNITE_TEST_AVATAR_OWNER_PILOT==='true'
const off=pilot || process.env.ARNITE_TEST_AVATAR_OFF==='true'
test('private profile photo selection is reviewed before any upload and does not transmit filename or identity',async({page})=>{
  test.skip(off,'flag-off build is checked separately')
  await page.setViewportSize({width:360,height:800})
  const calls=await mock(page)
  await page.goto('/')
  expect(calls).toHaveLength(0)
  await signIn(page)
  const field=page.getByLabel('Choose a private profile photo')
  await expect(field).toBeEnabled()
  const valid={name:'raw-private-name.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')}
  await field.setInputFiles({...valid,name:'bad.svg'})
  await expect(page.getByText('Choose a JPEG, PNG or WebP image no larger than 1 MB.')).toBeVisible()
  await field.setInputFiles(valid)
  await expect(page.getByRole('button',{name:'Save photo',exact:true})).toBeVisible()
  expect(calls).toEqual([{action:'read'}])
  await page.getByRole('button',{name:'Cancel photo change'}).click()
  await expect(page.getByRole('button',{name:'Save photo',exact:true})).toHaveCount(0)
  await field.setInputFiles(valid)
  await page.getByRole('button',{name:'Save photo',exact:true}).click()
  await expect(page.getByText('Profile photo saved.')).toBeVisible()
  expect(calls).toEqual([{action:'read'},{action:'replace',image:png,extension:'png',mime:'image/png'}])
  await expect(page.getByRole('button',{name:'Remove photo'})).toBeVisible()
  await expect(page.getByText('raw-private-name.png')).toHaveCount(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})
test('storage outage falls back to initials while allowing private removal',async({page})=>{
  test.skip(off,'flag-off build is checked separately')
  const calls=await mock(page,{image:null,photoPresent:true,temporarilyUnavailable:true})
  await signIn(page)
  await expect(page.getByText('Photo temporarily unavailable. You can still remove it.')).toBeVisible()
  await expect(page.getByRole('region',{name:'Profile photo'}).getByText('AF',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Remove photo'}).click()
  await expect(page.getByText('Profile photo removed.')).toBeVisible()
  expect(calls).toEqual([{action:'read'},{action:'remove'}])
})

test('production-default flag off renders ordinary account without photo request or upload controls',async({page})=>{
  test.skip(!off || pilot,'flag-on and owner pilot builds checked separately')
  const calls=await mock(page)
  await signIn(page)
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  await expect(page.getByLabel('Choose a private profile photo')).toHaveCount(0)
  await expect(page.getByRole('region',{name:'Profile photo'})).toHaveCount(0)
  expect(calls).toHaveLength(0)
})

test('owner pilot displays controls only for original Owner role after ordinary account proof',async({page})=>{
  test.skip(!pilot,'Owner pilot build only')
  const calls=await mock(page,{image:null},'owner')
  await signIn(page)
  await expect(page.getByText('Owner-only pilot.',{exact:false})).toBeVisible()
  await expect(page.getByLabel('Choose a private profile photo')).toBeEnabled()
  expect(calls).toEqual([{action:'read'}])
})
test('owner pilot hides controls and sends no request for Co-owner or general accounts',async({page})=>{
  test.skip(!pilot,'Owner pilot build only')
  const calls=await mock(page,{image:null},'co_owner')
  await signIn(page)
  await expect(page.getByRole('region',{name:'Profile photo'})).toHaveCount(0)
  expect(calls).toHaveLength(0)
})

for(const [status,message] of [
  [401,'Sign in again to manage your photo.'],[403,'Sign in again to manage your photo.'],
  [429,'Too many photo changes. Try again later.'],[503,'Photo service unavailable. Reload before trying again.'],
]) test('initial profile-photo error '+status+' displays only known safe status text',async({page})=>{
  test.skip(off,'general browser flag-on only')
  await mock(page,{image:null},'commenter',status)
  await signIn(page)
  await expect(page.getByText(message,{exact:true})).toBeVisible()
  await expect(page.getByText('private-provider-sentinel')).toHaveCount(0)
  await expect(page.getByLabel('Choose a private profile photo')).toBeDisabled()
})

for(const [status,reason,message] of [
  [429,'upload-burst','Several uploads were attempted recently. Wait up to two minutes.'],
  [429,'account-daily','Daily account upload limit reached. Uploads reset at midnight UTC; removal remains available.'],
  [429,'site-daily','Daily site upload limit reached. Uploads reset at midnight UTC; removal remains available.'],
  [422,'unknown','This photo could not be processed. Export a still JPEG, PNG or WebP no larger than 1 MB and try again.'],
]) test('photo replacement refusal is actionable and leaves removal available '+reason+' '+status,async({page})=>{
  test.skip(off,'general flag-on only')
  const calls=await mock(page,{image:webp},'commenter',0,{status,reason})
  await signIn(page)
  const field=page.getByLabel('Choose a private profile photo')
  await expect(field).toBeEnabled()
  await field.setInputFiles({name:'still.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await page.getByRole('button',{name:'Save photo',exact:true}).click()
  await expect(page.getByText(message,{exact:true})).toBeVisible()
  await expect(page.getByText('private-provider-sentinel')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Remove photo'})).toBeEnabled()
  await page.getByRole('button',{name:'Remove photo'}).click()
  await expect(page.getByText('Profile photo removed.')).toBeVisible()
  expect(calls.map(x=>x.action)).toEqual(['read','replace','remove'])
})
