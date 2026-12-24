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

test('sign in, edit a profile, preserve the session and restrict the admin UI', async ({ page }) => {
  await mockSupabase(page)
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('incorrect')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Unable to log in. Check your email and password. Account access may also be restricted; resetting a password does not lift a ban or suspension.')
  await expect(page.getByText(/Last used on this browser/)).toHaveCount(0)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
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
  await expect(page.getByText('Last used on this browser: Email and password')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Last used on this browser: Email and password')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('arnite.last-sign-in.v1'))).toBe('email')
})

test('signup and password recovery send PKCE requests and process the callback', async ({ page }) => {
  const calls = await mockSupabase(page)
  await page.goto('/signup')
  await page.getByLabel('Name', { exact: true }).fill('Test Member')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password (12+ characters)', { exact: true }).fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled()
  expect(calls.some((call) => call.pathname.endsWith('/signup'))).toBe(false)
  await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByText(/Check your inbox and spam folder for the verification email/)).toBeVisible()
  const signup = calls.find((call) => call.pathname.endsWith('/signup'))
  expect(signup.redirect).toMatch(/\/signin$/)
  expect(signup.body.code_challenge).toBeTruthy()
  expect(signup.body.data.display_name).toBe('Test Member')

  await page.goto('/forgot')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText(/If the address is eligible for recovery/)).toBeVisible()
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
  await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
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

test('verifies a signup using the emailed code on the site', async ({ page }) => {
  const calls = await mockSupabase(page)
  await page.goto('/verify')
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Resend verification email' }).click()
  await expect(page.getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled()
  await page.getByLabel('Verification code or link').fill('123456')
  await page.getByRole('button', { name: 'Verify email', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
  const request = calls.find((call) => call.pathname.endsWith('/verify'))
  expect(request.body).toMatchObject({ email, token: '123456', type: 'signup' })
})

test('verifies the original confirmation link without following localhost redirects', async ({ page }) => {
  const calls = await mockSupabase(page)
  await page.goto('/verify')
  const field = page.getByLabel('Verification code or link')
  await field.fill('https://unrelated.example/auth/v1/verify?token=test-token&type=signup')
  await page.getByRole('button', { name: 'Verify email', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('paste the original confirmation link')
  expect(calls.isConfirmed()).toBe(false)
  await field.fill('https://arnite-test.example/auth/v1/verify?token=test-token&type=signup&redirect_to=http%3A%2F%2Flocalhost%3A3000')
  await page.getByRole('button', { name: 'Verify email', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
  const request = calls.find((call) => call.pathname.endsWith('/verify'))
  expect(request.body).toMatchObject({ token_hash: 'test-token', type: 'signup' })
  expect(request.redirect).toBeNull()
})

test('uses the original recovery link directly on Arnite', async ({ page }) => {
  const calls = await mockSupabase(page)
  await page.goto('/reset')
  await page.getByLabel('Verification code or link').fill(
    'https://arnite-test.example/auth/v1/verify?token=test-recovery&type=recovery&redirect_to=http%3A%2F%2Flocalhost%3A3000',
  )
  await page.getByRole('button', { name: 'Verify reset', exact: true }).click()
  await page.getByLabel('New password').fill('Replacement-password-123!')
  await page.getByLabel('Confirm password').fill('Replacement-password-123!')
  await page.getByRole('button', { name: 'Update password' }).click()
  await expect(page).toHaveURL(/\/account$/)
  expect(calls.find((call) => call.pathname.endsWith('/verify')).body).toMatchObject({
    token_hash: 'test-recovery', type: 'recovery',
  })
})


test('existing users review account policies on mobile, with a scoped persistent receipt', async ({ page }) => {
  const calls = await mockSupabase(page, { accepted: false })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/signin')
  const notice = page.getByText(/We use your sign-in details/)
  await expect(notice.getByRole('link', { name: 'Terms of Use' })).toHaveAttribute('href', '/terms')
  await expect(notice.getByRole('link', { name: 'Privacy & Data Collection' })).toHaveAttribute('href', '/privacy')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Agree and continue' })).toBeDisabled()
  await expect(page.getByLabel('Display name')).toHaveCount(0)
  await page.goto('/site-editor')
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Read the public blog' })).toHaveAttribute('href', '/blog')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/account')
  await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
  await page.getByRole('button', { name: 'Agree and continue' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  const writes = calls.filter((call) => call.pathname.endsWith('/arnite_account_acknowledgments') && call.method === 'POST')
  expect(writes).toHaveLength(1)
  expect(writes[0].body).toEqual({ user_id: id, policy_version: '2026-12-14' })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
})

test('a recovery code can reset the password before the account-policy gate', async ({ page }) => {
  const calls = await mockSupabase(page, { accepted: false })
  await page.goto('/reset')
  await page.getByLabel('Verification code or link').fill(
    'https://arnite-test.example/auth/v1/verify?token=test-recovery&type=recovery',
  )
  await page.getByRole('button', { name: 'Verify reset', exact: true }).click()
  await page.getByLabel('New password').fill('New-test-password-123!')
  await page.getByLabel('Confirm password').fill('New-test-password-123!')
  await page.getByRole('button', { name: 'Update password' }).click()
  await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
  expect(calls.some((call) => call.method === 'PUT' && call.body?.password === 'New-test-password-123!')).toBe(true)
  expect(calls.some((call) => call.pathname.endsWith('/arnite_account_acknowledgments') && call.method === 'POST')).toBe(false)
})

test('privacy and terms are readable as public documents without a session or JavaScript', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 320, height: 740 } })
  await page.goto(baseURL + '/privacy')
  await expect(page.getByRole('heading', { name: 'Privacy & Data Collection' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your choices and privacy requests' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Terms of Use' }).click()
  await expect(page.getByRole('heading', { name: 'Terms of Use' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.locator('script')).toHaveCount(0)
  await page.close()
})

test('mobile login and signup modes are distinct and duplicate signup gives the same recovery choices', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await mockSupabase(page, { existing: true })
  await page.goto('/signin')
  const modes = page.getByRole('navigation', { name: 'Account options' })
  await expect(modes.getByRole('link', { name: 'Log in' })).toHaveAttribute('aria-current', 'page')
  await modes.getByRole('link', { name: 'Create account' }).click()
  await expect(page).toHaveURL(/\/signup$/)
  await expect(modes.getByRole('link', { name: 'Create account' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(/Already have an Arnite account\?/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  async function register(p) {
    await p.getByLabel('Name', { exact: true }).fill('Test Member')
    await p.getByLabel('Email', { exact: true }).fill(email)
    await p.getByLabel('Password (12+ characters)').fill(password)
    await p.getByLabel('Confirm password').fill(password)
    await p.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
    await p.getByRole('button', { name: 'Create account' }).click()
    await expect(p.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible()
  }

  const fresh = await context.newPage()
  try {
    await mockSupabase(fresh)
    await fresh.goto('/signup')
    await register(fresh)
    await register(page)
    await expect(page.getByRole('status')).toHaveText(await fresh.getByRole('status').innerText())
    const options = page.getByRole('region', { name: 'Existing account options' })
    const freshOptions = fresh.getByRole('region', { name: 'Existing account options' })
    // Compare DOM text rather than layout-dependent line breaks at different viewport sizes.
    await expect(options).toHaveText(await freshOptions.textContent())
    await expect(options.getByText(/Already verified your email/)).toBeVisible()
    await expect(options.getByRole('link', { name: 'Reset your password' })).toHaveAttribute('href', '/forgot')
    await freshOptions.getByRole('link', { name: 'Reset your password' }).click()
    await expect(fresh.getByRole('heading', { name: 'Reset password', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByText(/User already registered/i)).toHaveCount(0)
    await page.getByRole('link', { name: 'Log in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
    await expect(page.getByText(/Last used on this browser/)).toHaveCount(0)
  } finally {
    await fresh.close()
  }
})

test('private live profile card previews typing and discard without writing; existing save persists once', async ({ page }) => {
  await page.setViewportSize({width:320,height:760})
  await page.emulateMedia({reducedMotion:'reduce'})
  const calls=await mockSupabase(page)
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(email)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  const preview=page.getByRole('region',{name:'Live profile card'})
  const name=page.getByLabel('Display name',{exact:true})
  const card=preview.locator('.account-preview-card')
  await expect(preview.locator('.account-preview-state')).toHaveAttribute('aria-live','polite')
  await expect(preview.locator('.account-preview-state')).toHaveAttribute('aria-atomic','true')
  const writes=()=>calls.filter(c=>c.method==='PATCH'&&c.pathname.endsWith('/arnite_profiles'))
  await expect(preview.getByTestId('draft-display-name')).toHaveText('Test Member')
  await expect(preview.locator('.account-preview-state')).toHaveText('Saved profile')
  await expect(preview).not.toContainText(email)
  await expect(preview).not.toContainText('test-access-token')
  await name.fill('A'.repeat(60))
  await expect(preview.getByTestId('draft-display-name')).toHaveText('A'.repeat(60))
  await expect(preview.locator('.account-preview-state')).toHaveText('Unsaved changes')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=320)).toBe(true)
  await expect(card).toHaveCSS('transform','none')
  expect(writes()).toEqual([])
  await page.getByRole('button',{name:'Discard name edit'}).click()
  await expect(name).toHaveValue('Test Member')
  await expect(preview.getByTestId('draft-display-name')).toHaveText('Test Member')
  await expect(preview.locator('.account-preview-state')).toHaveText('Saved profile')
  expect(writes()).toEqual([])
  await name.fill('Never saved')
  await expect(preview.getByTestId('draft-display-name')).toHaveText('Never saved')
  await page.reload()
  await expect(name).toHaveValue('Test Member')
  expect(writes()).toEqual([])
  await name.fill('Arnite Preview')
  await expect(preview.getByTestId('draft-display-name')).toHaveText('Arnite Preview')
  await page.getByRole('button',{name:'Save profile'}).click()
  await expect(page.getByText('Profile saved.')).toBeVisible()
  await expect(preview.locator('.account-preview-state')).toHaveText('Saved profile')
  expect(writes()).toHaveLength(1)
  expect(writes()[0].body).toEqual({display_name:'Arnite Preview'})
  await page.reload()
  await expect(preview.getByTestId('draft-display-name')).toHaveText('Arnite Preview')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=320)).toBe(true)
})

test('an in-flight profile response cannot restore the old account after sign-out',async ({page})=>{
  await mockSupabase(page)
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(email)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  let release,enteredResolve
  const entered=new Promise(resolve=>{enteredResolve=resolve})
  const paused=new Promise(resolve=>{release=resolve})
  let delayed=false
  await page.route('https://arnite-test.example/rest/v1/arnite_profiles?**',async route=>{
    if(route.request().method()!=='GET'||delayed) return route.fallback()
    delayed=true
    enteredResolve()
    await paused
    await route.fulfill({json:{display_name:'Old delayed identity',role:'owner'}})
  })
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await entered
  await page.getByRole('button',{name:'Sign out'}).click()
  await expect(page).toHaveURL(/\/signin$/)
  release()
  await expect(page.getByRole('heading',{name:'Log in',exact:true})).toBeVisible()
  await expect(page.getByText('Old delayed identity')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Open admin panel'})).toHaveCount(0)
  // A subsequent signed-in account fetch can complete normally.
  await page.getByLabel('Email',{exact:true}).fill(email)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByLabel('Display name',{exact:true})).toHaveValue('Test Member')
  await expect(page.getByText('Old delayed identity')).toHaveCount(0)
})
