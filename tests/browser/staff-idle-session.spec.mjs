import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const api = 'https://arnite-test.example'
const userId = '3c7c1b3b-878c-4c21-ba14-bbe9c4ee37f1'
const email = 'staff-timeout-fixture@example.test'
const min = 60_000
const mockedUser = { id: userId, email, aud: 'authenticated', role: 'authenticated', app_metadata: { provider: 'email' } }

async function mockSession(page, role = 'owner') {
  const calls = []
  await page.route(api + '/**', (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (pathname === '/auth/v1/settings') return route.fulfill({ json: { external: {} } })
    if (pathname === '/auth/v1/token') {
      // A synthetic session ID for correlation tests, never an authorization token.
      const payload = Buffer.from(JSON.stringify({ session_id: randomUUID() })).toString('base64url')
      return route.fulfill({ json: { user: mockedUser,
        access_token: 'test.' + payload + '.fixture', refresh_token: 'fixture-refresh', expires_in: 3600 } })
    }
    if (pathname === '/auth/v1/logout') {
      calls.push(searchParams.get('scope'))
      return route.fulfill({ status: 204 })
    }
    if (pathname.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Fixture Owner', role } })
    if (pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    return route.abort()
  })
  return calls
}

async function logIn(page, { first = true } = {}) {
  if (first) await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('Synthetic-pass-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

async function enable(page) {
  await page.getByRole('button', { name: 'Turn on browser auto sign-out' }).click()
  await expect(page.getByRole('button', { name: 'Turn off browser auto sign-out' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem('arnite.staff-idle.activity.v1')))).toBe(true)
}

test('staff opt in, get a warning before expiry and sign out only this browser', async ({ page }) => {
  const calls = await mockSession(page)
  await page.clock.install()
  await logIn(page)
  await page.clock.fastForward(16 * min)
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  expect(calls).toEqual([])
  await enable(page)
  await page.clock.fastForward(14 * min + 5_000)
  await expect(page.getByRole('complementary', { name: 'Browser sign-out warning' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stay signed in' })).toBeVisible()
  await page.clock.fastForward(min)
  await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
  await expect(page.getByText(/This browser signed out after 15 minutes/)).toBeVisible()
  expect(calls).toEqual(['local'])

  await logIn(page, { first: false })
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
  await expect(page.getByText(/This browser signed out after 15 minutes/)).toHaveCount(0)
  expect(calls).toEqual(['local', 'local'])
})

test('leaving a workspace and reloading does not renew a stale session', async ({ page }) => {
  const calls = await mockSession(page)
  await page.clock.install()
  await logIn(page)
  await enable(page)
  await page.goto('/')
  await page.clock.fastForward(16 * min)
  expect(calls).toEqual([]) // Homepage remains public; no auth document timer runs here.
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
  await expect(page.getByLabel('Display name')).toHaveCount(0)
  expect(calls).toEqual(['local'])
})

test('another open workspace tab can extend the browser timer before either tab expires', async ({ page, context }) => {
  const calls = await mockSession(page)
  const start = new Date()
  await page.clock.install({ time: start })
  await logIn(page)
  await enable(page)
  const other = await context.newPage()
  try {
    const otherCalls = await mockSession(other)
    await other.clock.install({ time: start })
    await other.goto('/account')
    await expect(other.getByRole('heading', { name: 'Your account' })).toBeVisible()
    await page.clock.fastForward(14 * min + 10_000)
    await other.clock.fastForward(14 * min + 10_000)
    await page.bringToFront()
    await expect(page.getByRole('complementary', { name: 'Browser sign-out warning' })).toBeVisible()
    await page.getByLabel('Display name').press('Home')
    await expect(page.getByRole('complementary', { name: 'Browser sign-out warning' })).toHaveCount(0)
    await other.bringToFront()
    await other.clock.fastForward(min + 10_000)
    await expect(other.getByRole('heading', { name: 'Your account' })).toBeVisible()
    expect([...calls, ...otherCalls]).toEqual([])
    await other.clock.fastForward(15 * min)
    await expect(other.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
    expect([...calls, ...otherCalls]).toEqual(['local'])
  } finally {
    await other.close()
  }
})

test('staff can reverse the option without changing regular sign in', async ({ page }) => {
  const calls = await mockSession(page, 'admin')
  await page.clock.install()
  await logIn(page)
  await enable(page)
  await page.getByRole('button', { name: 'Turn off browser auto sign-out' }).click()
  await page.clock.fastForward(16 * min)
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  expect(calls).toEqual([])
})

test('ordinary members are unaffected by the browser staff preference', async ({ page }) => {
  const calls = await mockSession(page, 'user')
  await page.addInitScript(() => localStorage.setItem('arnite.staff-idle.enabled.v1', '1'))
  await page.clock.install()
  await logIn(page)
  await page.clock.fastForward(16 * min)
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Browser auto sign-out' })).toHaveCount(0)
  expect(calls).toEqual([])
})
