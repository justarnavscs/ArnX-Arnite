import { expect, test } from '@playwright/test'

const email = 'test-member@example.com'
const password = 'Test-password-123!'
const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'

async function mockSupabase(page) {
  let name = 'Test Member'
  const user = { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }
  const session = { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 }
  const calls = []
  await page.route('https://arnite-test.example/**', async (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const body = request.postDataJSON()
    calls.push({ pathname, method: request.method(), body, redirect: searchParams.get('redirect_to') })

    if (pathname.endsWith('/signup') || pathname.endsWith('/user')) return route.fulfill({ json: { user } })
    if (pathname.endsWith('/recover') || pathname.endsWith('/logout')) return route.fulfill({ json: {} })
    if (pathname.endsWith('/token')) {
      if (body.password === 'incorrect') {
        return route.fulfill({ status: 400, json: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' } })
      }
      return route.fulfill({ json: session })
    }
    if (pathname.endsWith('/arnite_profiles')) {
      if (request.method() === 'PATCH') name = body.display_name
      return route.fulfill({ json: { display_name: name, role: 'user' } })
    }
    return route.abort()
  })
  return calls
}

test('sign in, edit a profile, preserve the session and restrict the admin UI', async ({ page }) => {
  await mockSupabase(page)
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('incorrect')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.')
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
  await page.getByLabel('Display name').fill('Updated Member')
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Display name')).toHaveValue('Updated Member')
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to your account' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/signin$/)
})

test('signup and password recovery send PKCE requests and process the callback', async ({ page }) => {
  const calls = await mockSupabase(page)
  await page.goto('/signup')
  await page.getByLabel('Name', { exact: true }).fill('Test Member')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password (12+ characters)', { exact: true }).fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText(/Check your email for a confirmation link/)).toBeVisible()
  const signup = calls.find((call) => call.pathname.endsWith('/signup'))
  expect(signup.redirect).toMatch(/\/signin$/)
  expect(signup.body.code_challenge).toBeTruthy()
  expect(signup.body.data.display_name).toBe('Test Member')

  await page.goto('/forgot')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText(/If an account exists/)).toBeVisible()
  const recover = calls.find((call) => call.pathname.endsWith('/recover'))
  expect(recover.redirect).toMatch(/\/reset$/)
  expect(recover.body.code_challenge).toBeTruthy()

  await page.goto('/reset?code=some-test-code')
  await page.getByLabel('New password').fill('Replacement-password-123!')
  await page.getByLabel('Confirm password').fill('Replacement-password-123!')
  await page.getByRole('button', { name: 'Update password' }).click()
  await expect(page).toHaveURL(/\/account$/)
  expect(calls.some((call) => call.method === 'PUT' && call.body?.password === 'Replacement-password-123!')).toBe(true)
})

test('mobile visitors can reach sign-in from the portfolio', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /Arnav Agarwal/ }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow')
})

test('suggest a password that satisfies each new rule', async ({ page }) => {
  await mockSupabase(page)
  await page.goto('/signup')
  await page.getByRole('button', { name: 'Suggest a strong password' }).click()
  const suggested = await page.getByLabel('Password (12+ characters)', { exact: true }).inputValue()
  expect(suggested).toHaveLength(20)
  expect(suggested).toMatch(/[A-Z]/)
  expect(suggested).toMatch(/[a-z]/)
  expect(suggested).toMatch(/[0-9]/)
  expect(suggested).toMatch(/[^A-Za-z0-9]/)
  await expect(page.getByLabel('Confirm password')).toHaveValue(suggested)
})
