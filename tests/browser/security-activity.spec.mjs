import { expect, test } from '@playwright/test'

const ID = '67e5bb43-c6fa-4719-9d71-31f78680451f'
const LOGIN = { at: '2026-12-18T00:50:00.000Z', kind: 'login' }

async function mockAccess(page, role, response) {
  const user = { id: ID, email: 'security-fixture@example.test', aud: 'authenticated', app_metadata: {}, user_metadata: {} }
  const calls = []
  await page.route('https://arnite-test.example/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/token')) return route.fulfill({
      json: { user, access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600 },
    })
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles')) return route.fulfill({
      json: url.searchParams.has('id') ? { role, display_name: 'Security fixture' } : [],
    })
    if (url.pathname.endsWith('/rpc/arnite_security_activity')) {
      calls.push(request.postDataJSON())
      return response(route, calls.at(-1))
    }
    return route.fulfill({ json: [] })
  })
  return calls
}

async function signIn(page) {
  await page.getByLabel('Email', { exact: true }).fill('security-fixture@example.test')
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

test('guest is redirected and a member sees only sanitized personal activity at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const calls = await mockAccess(page, 'viewer', route => route.fulfill({ json: [{ ...LOGIN, ip_address: 'must-not-render' }] }))
  await page.goto('/account-activity')
  await expect(page).toHaveURL(/\/signin$/)
  expect(calls).toEqual([])
  await signIn(page)
  await page.getByRole('link', { name: 'Security activity', exact: true }).click()
  await expect(page).toHaveURL(/\/account-activity$/)
  await expect(page.getByText('Sign-in attempt recorded', { exact: true })).toBeVisible()
  await expect(page.getByText('must-not-render')).toHaveCount(0)
  await expect(page.getByText('Site-wide account activity')).toHaveCount(0)
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every(x => x.p_expected_user_id === ID && x.p_site_wide === false)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('staff without owner role never request the site-wide feed', async ({ page }) => {
  const calls = await mockAccess(page, 'admin', route => route.fulfill({ json: [] }))
  await page.goto('/signin')
  await signIn(page)
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Site-wide account activity' })).toHaveCount(0)
  expect(calls).toEqual([])
})

test('owner dashboard displays only a reference and distinguishes no records from a read failure', async ({ page }) => {
  let view = 'recorded'
  const calls = await mockAccess(page, 'owner', route => {
    if (view === 'failed') return route.fulfill({ status: 403, json: { code: '42501', message: 'private error must not render' } })
    return route.fulfill({ json: view === 'empty' ? [] : [{ ...LOGIN, account_ref: 'abc123123abc', actor_username: 'private actor' }] })
  })
  await page.goto('/signin')
  await signIn(page)
  await page.goto('/admin')
  await page.getByRole('button',{name:'Site-wide account activity',exact:true}).click()
  const section = page.getByRole('region', { name: 'Site-wide account activity' })
  await expect(section.getByText('abc123123abc')).toBeVisible()
  await expect(section.getByText('private actor')).toHaveCount(0)
  expect(calls.every(x => x.p_expected_user_id === ID && x.p_site_wide === true)).toBe(true)
  view = 'empty'
  await section.getByRole('button', { name: 'Refresh site-wide account activity' }).click()
  await expect(section.getByText(/^No recorded events/)).toBeVisible()
  view = 'failed'
  await section.getByRole('button', { name: 'Refresh site-wide account activity' }).click()
  await expect(section.getByRole('alert')).toHaveText(/Couldn’t load account activity securely/)
  await expect(section.getByText(/^No recorded events/)).toHaveCount(0)
  await expect(section.getByText('private error must not render')).toHaveCount(0)
})
