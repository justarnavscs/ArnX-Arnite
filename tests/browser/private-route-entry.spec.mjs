import { expect, test } from '@playwright/test'

const staffPaths = ['/admin','/editor','/site-editor','/push-editor','/newsletter-admin']
const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'

async function viewerFixture(page) {
  const unexpectedPrivateReads = []
  const user = { id, email:'confirmed-viewer@example.test',role:'authenticated',aud:'authenticated',
    email_confirmed_at:'2026-12-18T00:00:00Z' }
  await page.route('https://arnite-test.example/**', route=>{
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/settings')) return route.fulfill({ json:{external:{}} })
    if (url.pathname.endsWith('/token')) return route.fulfill({ json:{user, access_token:'fixture-access-token',
      refresh_token:'fixture-refresh-token', expires_in:3600} })
    if (url.pathname.endsWith('/arnite_profiles') && url.searchParams.get('id')==='eq.'+id)
      return route.fulfill({json:{role:'viewer', display_name:'Fixture viewer'}})
    if (url.pathname.endsWith('/arnite_account_acknowledgments'))
      return route.fulfill({json:[{policy_version:'2026-12-14'}]})
    unexpectedPrivateReads.push(url.pathname)
    return route.abort()
  })
  await page.route('**/api/{push,newsletter}**', route=>{
    unexpectedPrivateReads.push(new URL(route.request().url()).pathname)
    return route.abort()
  })
  return { user, unexpectedPrivateReads }
}

test('pasting staff URLs while signed out redirects to sign-in, not a staff screen', async ({page})=>{
  const f=await viewerFixture(page)
  for (const path of [...staffPaths,'/account-activity']) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/signin$/)
    await expect(page.getByRole('heading',{name:'Log in'})).toBeVisible()
  }
  await page.goto('/forgot')
  await expect(page.getByRole('heading',{name:'Reset password'})).toBeVisible()
  await page.goto('/reset')
  await expect(page.getByRole('heading',{name:'Verify password reset'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Verify reset',exact:true})).toBeVisible()
  await expect(page.getByLabel('New password',{exact:true})).toHaveCount(0)
  expect(f.unexpectedPrivateReads).toEqual([])
})

test('a signed-in confirmed viewer cannot open any staff URL or cause staff-data requests', async ({page})=>{
  const f=await viewerFixture(page)
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(f.user.email)
  await page.getByLabel('Password',{exact:true}).fill('Fixture-only-password!')
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  for (const path of staffPaths) {
    await page.goto(path)
    await expect(page.getByRole('heading',{name:'Not authorised'})).toBeVisible()
  }
  expect(f.unexpectedPrivateReads).toEqual([])
})
