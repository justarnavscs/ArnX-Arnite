import { expect, test } from '@playwright/test'

const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const activeId = '00000000-0000-4000-8000-000000000002'
const firefoxId = '00000000-0000-4000-8000-000000000003'
const safariId = '00000000-0000-4000-8000-000000000004'
const user = { id, email: 'devices-fixture@example.test', aud: 'authenticated' }
const time = '2026-12-16T15:00:00Z'
const fixtures = [
  { session_id: activeId, current_device: true, browser: 'Chrome', platform: 'Android', signed_in_at: time },
  { session_id: firefoxId, current_device: false, browser: 'Firefox', platform: 'Windows', signed_in_at: time },
  { session_id: safariId, current_device: false, browser: 'Safari', platform: 'macOS', signed_in_at: null },
]

async function mock(page, { acknowledged = true, unsupported = false } = {}) {
  let sessions = [...fixtures]
  const calls = []
  await page.route('https://arnite-test.example/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const body = request.postDataJSON()
    if (path.endsWith('/settings')) return route.fulfill({ json: { external: { google: false, github: false } } })
    if (path.endsWith('/token')) return route.fulfill({ json: { user, access_token: 'test-token', refresh_token: 'test-refresh', expires_in: 3600 } })
    if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Fixture member', role: 'commenter' } })
    if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: acknowledged ? [{ policy_version: '2026-12-14' }] : [] })
    if (path.endsWith('/recover')) {
      calls.push(['recover', body])
      return route.fulfill({ json: {} })
    }
    if (path.endsWith('/arnite_list_device_sessions')) {
      expect(body).toEqual({ expected_user_id: id })
      calls.push(['list', body])
      return unsupported ? route.fulfill({ status: 404, json: { code: 'PGRST202' } }) : route.fulfill({ json: sessions })
    }
    if (path.endsWith('/arnite_end_device_session')) {
      calls.push(['end', body])
      expect(body).toEqual({ expected_user_id: id, expected_session_id: activeId, target_session_id: firefoxId })
      sessions = sessions.filter((item) => item.session_id !== firefoxId)
      return route.fulfill({ json: 1 })
    }
    if (path.endsWith('/arnite_end_other_device_sessions')) {
      calls.push(['endOthers', body])
      expect(body).toEqual({ expected_user_id: id, expected_session_id: activeId })
      sessions = sessions.filter((item) => item.current_device)
      return route.fulfill({ json: 1 })
    }
    return route.abort()
  })
  return calls
}

async function login(page) {
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
}

test('mobile account settings opens Active devices and password reset without changing existing profile data', async ({ page }) => {
  const calls = await mock(page)
  await page.setViewportSize({ width: 360, height: 800 })
  await login(page)
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await expect(page.getByLabel('Display name')).toHaveValue('Fixture member')
  for (const [name, href] of [
    ['Browser notifications', '/browser-notifications'], ['Email preferences', '/notifications'],
    ['Appearance and site settings', '/settings'], ['Install Arnite', '/install'],
  ]) await expect(page.getByRole('link', { name, exact: false })).toHaveAttribute('href', href)
  const privacy = page.getByRole('region', { name: 'Privacy', exact: true })
  await expect(privacy.getByRole('link', { name: /Privacy & data collection/ })).toHaveAttribute('href', '/privacy')
  await expect(privacy.getByRole('link', { name: /Terms of use/ })).toHaveAttribute('href', '/terms')
  await page.getByRole('link', { name: /Active devices/ }).click()
  await expect(page.getByRole('heading', { name: 'Active devices' })).toBeVisible()
  const list = page.getByRole('list', { name: 'Signed-in browsers' })
  await expect(list.getByText('This device', { exact: true })).toBeVisible()
  const current = list.getByRole('listitem').filter({ has: page.getByText('This device', { exact: true }) })
  await expect(current.getByText('Chrome · Android')).toBeVisible()
  await expect(current.getByRole('button')).toHaveCount(0)
  await expect(list.getByText('Firefox · Windows')).toBeVisible()
  await expect(page.getByText('An access token already issued', { exact: false })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Back to your account' }).click()
  await page.getByRole('link', { name: /Reset password/ }).click()
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible()
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(user.email)
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText('If an account exists', { exact: false })).toBeVisible()
  expect(calls.some(([op, body]) => op === 'recover' && body.email === user.email)).toBe(true)
})

test('ending one or all other sessions asks for confirmation and keeps the current browser', async ({ page }) => {
  const calls = await mock(page)
  await login(page)
  await page.goto('/active-devices')
  const firefox = page.getByRole('listitem').filter({ hasText: 'Firefox · Windows' })
  page.once('dialog', (dialog) => dialog.dismiss())
  await firefox.getByRole('button', { name: 'Sign out this device' }).click()
  expect(calls.some(([op]) => op === 'end')).toBe(false)
  page.once('dialog', (dialog) => dialog.accept())
  await firefox.getByRole('button', { name: 'Sign out this device' }).click()
  await expect(firefox).toHaveCount(0)
  await expect(page.getByText('Signed out one other session.')).toBeVisible()
  await expect(page.getByText('Safari · macOS')).toBeVisible()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Sign out all other devices' }).click()
  await expect(page.getByText('This device', { exact: true })).toBeVisible()
  await expect(page.getByText('No other sessions are listed.')).toBeVisible()
  expect(calls.map(([op]) => op).filter(x => x.startsWith('end'))).toEqual(['end','endOthers'])
})

test('device management is gated by account policies and fails safely without the migration', async ({ page, browser, baseURL }) => {
  const gated = await mock(page, { acknowledged: false })
  await login(page)
  await page.goto('/active-devices')
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
  expect(gated.some(([op]) => op === 'list')).toBe(false)

  const fallback = await browser.newPage({ baseURL })
  await mock(fallback, { unsupported: true })
  await login(fallback)
  await fallback.goto('/active-devices')
  await expect(fallback.getByRole('alert')).toContainText('Device sessions aren’t available right now.')
  await expect(fallback.getByRole('button', { name: /Sign out/ })).toHaveCount(0)
  await expect(fallback.getByRole('link', { name: 'Back to your account' })).toBeVisible()
  await fallback.close()
})
