import { expect, test } from '@playwright/test'

const email = 'test-member@example.com'
const password = 'Test-password-123!'
const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'

async function mockSupabase(page, { accepted = true, existing = false } = {}) {
  let name = 'Test Member'
  let confirmed = false
  const user = { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }
  const session = { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 }
  const calls = []
  await page.route('https://arnite-test.example/**', async (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const body = request.postDataJSON()
    calls.push({ pathname, method: request.method(), body, redirect: searchParams.get('redirect_to') })

    if (existing && pathname.endsWith('/signup')) {
      return route.fulfill({ status: 422, json: { error_code: 'user_already_exists', msg: 'User already registered' } })
    }
    if (pathname.endsWith('/user') && request.method() === 'GET') return route.fulfill({ json: user })
    if (pathname.endsWith('/signup') || pathname.endsWith('/user')) return route.fulfill({ json: { user } })
    if (pathname.endsWith('/verify')) { confirmed = true; return route.fulfill({ json: session }) }
    if (pathname.endsWith('/recover') || pathname.endsWith('/logout') || pathname.endsWith('/resend')) return route.fulfill({ json: {} })
    if (pathname.endsWith('/token')) {
      if (body.password === 'incorrect') {
        return route.fulfill({ status: 400, json: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' } })
      }
      return route.fulfill({ json: session })
    }
    if (pathname.endsWith('/arnite_account_acknowledgments')) {
      if (request.method() === 'POST') {
        expect(body).toEqual({ user_id: id, policy_version: '2026-12-14' })
        expect(request.headers().authorization).toBe('Bearer test-access-token')
        accepted = true
        return route.fulfill({ status: 201, body: '' })
      }
      expect(searchParams.get('user_id')).toBe('eq.' + id)
      expect(searchParams.get('policy_version')).toBe('eq.2026-12-14')
      return route.fulfill({ json: accepted ? [{ policy_version: '2026-12-14' }] : [] })
    }
    if (pathname.endsWith('/arnite_profiles')) {
      if (request.method() === 'PATCH') name = body.display_name
      return route.fulfill({ json: { display_name: name, role: 'user' } })
    }
    return route.abort()
  })
  return Object.assign(calls, { isConfirmed: () => confirmed })
}

test('first sign-in distinguishes account agreement from optional preferences and remembers server receipt after local data clear', async ({ page, context }) => {
  const calls = await mockSupabase(page, { accepted: false })
  const optionalWrites = []
  page.on('request', request => {
    if (/\/api\/(push|newsletter)/.test(new URL(request.url()).pathname) && request.method() !== 'GET') optionalWrites.push(request.method())
  })
  await page.setViewportSize({ width: 320, height: 800 })
  async function signIn() {
    await page.goto('/signin')
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Log in', exact: true }).click()
  }
  await signIn()
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Required for account access' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Optional preferences' })).toBeVisible()
  await expect(page.getByText(/Continuing here does not enable or change them/)).toBeVisible()
  await expect(page.getByText(/Account policy version 2026-12-14/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Agree and continue' })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
  await page.getByRole('button', { name: 'Agree and continue' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await context.clearCookies()
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
  await signIn()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toHaveCount(0)
  expect(calls.filter(call => call.pathname.endsWith('/arnite_account_acknowledgments') && call.method === 'POST')).toHaveLength(1)
  expect(optionalWrites).toEqual([])
})
