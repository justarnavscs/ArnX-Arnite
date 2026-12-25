import { expect, test } from '@playwright/test'

async function fixture(page) {
  const calls = []
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', (route) => route.fulfill({
    contentType: 'application/javascript',
    body: `window.captchaHistory = []; window.turnstile = {
      render(node, opts) { window.captchaFixture = opts; window.captchaHistory.push(opts); node.textContent = 'Fixture challenge'; return 'fixture-' + window.captchaHistory.length },
      remove() { window.captchaFixture = null }
    }`,
  }))
  await page.route('https://arnite-test.example/**', (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (request.method() === 'POST') calls.push({ pathname, body: request.postDataJSON() })
    if (pathname.endsWith('/settings')) return route.fulfill({ json: { external: { github: true } } })
    if (pathname.endsWith('/token')) return route.fulfill({ status: 400, json: { error_code: 'invalid_credentials' } })
    if (pathname.endsWith('/signup')) return route.fulfill({ status: 422, json: { error_code: 'user_already_exists' } })
    return route.fulfill({ json: {} })
  })
  return calls
}

async function challenge(page, token) {
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  await page.evaluate((value) => window.captchaFixture.callback(value), token)
}

test('mobile sign-in requires a fresh proof and invalidates failed and expired attempts', async ({ page }) => {
  await fixture(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill('member@example.com')
  await page.getByLabel('Password', { exact: true }).fill('incorrect')
  const submit = page.getByRole('button', { name: 'Log in', exact: true })
  await expect(submit).toBeDisabled()
  await challenge(page, 'token-one')
  await expect(submit).toBeEnabled()
  await page.evaluate(() => window.captchaFixture['expired-callback']())
  await expect(submit).toBeDisabled()
  await page.getByRole('button', { name: 'Try security check again' }).click()
  await challenge(page, 'token-two')
  const response = page.waitForRequest((r) => r.url().includes('/token?grant_type=password'))
  await submit.click()
  expect((await response).postDataJSON().gotrue_meta_security.captcha_token).toBe('token-two')
  await expect(submit).toBeDisabled()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('token-two')
  await challenge(page, 'token-three')
  await expect(submit).toBeEnabled()
})

test('signup and reset recovery pass proof to hosted SDK while verification stays available', async ({ page }) => {
  const calls = await fixture(page)
  await page.goto('/signup')
  await page.getByLabel('Name', { exact: true }).fill('Test Member')
  await page.getByLabel('Email', { exact: true }).fill('member@example.com')
  await page.getByLabel('Password (12+ characters)', { exact: true }).fill('Example-password-123!')
  await page.getByLabel('Confirm password').fill('Example-password-123!')
  await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
  const signup = page.getByRole('button', { name: 'Create account' })
  await expect(signup).toBeDisabled()
  await challenge(page, 'signup-proof')
  await signup.click()
  await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible()
  expect(calls.find((call) => call.pathname.endsWith('/signup')).body.gotrue_meta_security.captcha_token).toBe('signup-proof')
  await page.goto('/forgot')
  await page.getByLabel('Email').fill('member@example.com')
  await challenge(page, 'recover-proof')
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText(/If the address is eligible for recovery/)).toBeVisible()
  expect(calls.find((call) => call.pathname.endsWith('/recover')).body.gotrue_meta_security.captcha_token).toBe('recover-proof')
  await page.goto('/verify')
  await page.getByLabel('Email address').fill('member@example.com')
  await page.getByLabel('Verification code or link').fill('123456')
  await expect(page.getByRole('button', { name: 'Verify email', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Resend verification email' })).toBeDisabled()
  await challenge(page, 'resend-proof')
  await page.getByRole('button', { name: 'Resend verification email' }).click()
  await expect(page.getByRole('button', { name: /Resend in/ })).toBeDisabled()
  expect(calls.find((call) => call.pathname.endsWith('/resend')).body.gotrue_meta_security.captcha_token).toBe('resend-proof')
})

test('provider remains available when challenge fails', async ({ page }) => {
  await fixture(page)
  await page.goto('/signin')
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  await page.evaluate(() => window.captchaFixture['error-callback']())
  await expect(page.getByRole('button', { name: 'Try security check again' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeEnabled()
})

test('unavailable provider script fails closed, retry does not submit protected request, keyboard-accessible notice remains', async ({ page }) => {
  const calls = await fixture(page)
  await page.unroute('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit')
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.abort('failed'))
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact:true }).fill('member@example.com')
  await page.getByLabel('Password', { exact:true }).fill('incorrect')
  await expect(page.getByRole('status').filter({hasText:'could not load'})).toBeVisible()
  const retry = page.getByRole('button',{name:'Try security check again'})
  await retry.focus()
  await expect(retry).toBeFocused()
  await retry.press('Enter')
  await expect(retry).toBeVisible()
  await expect(page.getByRole('button',{name:'Log in',exact:true})).toBeDisabled()
  expect(calls.filter(c=>c.pathname.endsWith('/token'))).toHaveLength(0)
  await expect(page.getByRole('button',{name:'Sign in with GitHub'})).toBeEnabled()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('320px authentication shell selects compact provider widget and permits normal verification flow', async ({ page }) => {
  await fixture(page)
  await page.setViewportSize({ width:320, height:640 })
  await page.goto('/signin')
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  expect(await page.evaluate(()=>window.captchaFixture.size)).toBe('compact')
  await challenge(page,'compact-fixture-proof')
  await expect(page.getByRole('button',{name:'Log in',exact:true})).toBeEnabled()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('transient network and timeout recover once, stale callbacks never submit and exhausted retry is manual',async({page})=>{
  const calls=await fixture(page)
  await page.setViewportSize({width:320,height:640})
  await page.goto('/signin')
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  await page.getByLabel('Email',{exact:true}).fill('member@example.com')
  await page.getByLabel('Password',{exact:true}).fill('incorrect')
  const submit=page.getByRole('button',{name:'Log in',exact:true})
  expect(await page.evaluate(()=>window.captchaFixture['refresh-timeout'])).toBe('never')
  expect(await page.evaluate(()=>window.captchaFixture.retry)).toBe('never')
  expect(await page.evaluate(()=>window.captchaFixture.size)).toBe('compact')
  await page.evaluate(()=>{
    window.captchaHistory[0]['error-callback']('200500')
    window.captchaHistory[0].callback('stale-before-retry')
    window.captchaHistory[0]['timeout-callback']()
  })
  await expect(submit).toBeDisabled()
  await expect.poll(()=>page.evaluate(()=>window.captchaHistory.length)).toBe(2)
  await page.evaluate(()=>window.captchaHistory[0].callback('stale-after-retry'))
  await expect(submit).toBeDisabled()
  await page.evaluate(()=>window.captchaFixture['timeout-callback']())
  await expect(page.getByText('The security check timed out. Try again.')).toBeVisible()
  await page.evaluate(()=>window.captchaHistory[1].callback('retired-timeout'))
  await page.waitForTimeout(1100)
  expect(await page.evaluate(()=>window.captchaHistory.length)).toBe(2)
  expect(calls.filter(c=>c.pathname.endsWith('/token'))).toHaveLength(0)
  await expect(submit).toBeDisabled()
  await page.getByRole('button',{name:'Try security check again'}).click()
  await expect.poll(()=>page.evaluate(()=>window.captchaHistory.length)).toBe(3)
  await page.evaluate(()=>window.captchaHistory[1].callback('stale-after-manual'))
  await expect(submit).toBeDisabled()
  await challenge(page,'fresh-after-manual')
  await expect(submit).toBeEnabled()
  const request=page.waitForRequest(r=>r.url().includes('/token?grant_type=password'))
  await submit.click()
  expect((await request).postDataJSON().gotrue_meta_security.captcha_token).toBe('fresh-after-manual')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('permanent, clock and challenge errors are manual only with safe guidance',async({page})=>{
  const calls=await fixture(page)
  await page.goto('/signin')
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  for(const [index,code,notice] of [
    [1,'110200','The security check is not configured correctly for this site.'],
    [2,200100,'Check that your device date and time are set automatically'],
    [3,'600123','Verification did not complete.'],
    [4,'private-provider-sentinel','The security check could not complete.']
  ]) {
    await page.evaluate(value=>window.captchaFixture['error-callback'](value),code)
    await expect(page.getByRole('status').filter({hasText:notice})).toBeVisible()
    await page.waitForTimeout(900)
    expect(await page.evaluate(()=>window.captchaHistory.length)).toBe(index)
    await page.evaluate(()=>window.captchaHistory.at(-1).callback('retired-token'))
    await expect(page.getByRole('button',{name:'Log in',exact:true})).toBeDisabled()
    await expect(page.getByText('private-provider-sentinel')).toHaveCount(0)
    await page.getByRole('button',{name:'Try security check again'}).click()
    await expect.poll(()=>page.evaluate(()=>window.captchaHistory.length)).toBe(index+1)
  }
  expect(calls.filter(c=>c.pathname.endsWith('/token'))).toHaveLength(0)
})

test('navigation retires pending retry and old widget cannot revive a new form',async({page})=>{
  const calls=await fixture(page)
  await page.goto('/signin')
  await expect(page.getByText('Fixture challenge')).toBeVisible()
  await page.evaluate(()=>{
    window.captchaFixture['error-callback']('110600')
    document.querySelector('a[href="/forgot"]').click()
  })
  await expect(page.getByRole('heading',{name:'Reset password'})).toBeVisible()
  await expect.poll(()=>page.evaluate(()=>window.captchaHistory.length)).toBe(2)
  await page.evaluate(()=>window.captchaHistory[0].callback('old-login'))
  await page.waitForTimeout(1100)
  expect(await page.evaluate(()=>window.captchaHistory.length)).toBe(2)
  await expect(page.getByRole('button',{name:'Send reset link'})).toBeDisabled()
  expect(calls.filter(c=>c.pathname.endsWith('/recover'))).toHaveLength(0)
})
