import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { providerReturnUrl, validateProviderStart } from '../../src/lib/provider-signin.js'

const api = 'https://arnite-test.example'
const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const user = { id, email: 'oauth-test@example.test', aud: 'authenticated' }

for (const [provider, label] of [['google', 'Google'], ['github', 'GitHub']]) {
  test(`${label} uses PKCE, a fixed callback, and the same account-policy gate`, async ({ page, baseURL }) => {
    let challenge
    let exchanged = false
    let accepted = false
    const registration = provider === 'github'
    const providerAction = registration ? 'Continue with ' : 'Sign in with '
    const unauthorizedReturn = 'https://unrelated.test/'
    await page.route(api + '/**', (intercept) => {
      const request = intercept.request()
      const url = new URL(request.url())
      if (url.pathname === '/auth/v1/settings') {
        return intercept.fulfill({ json: { external: { google: provider === 'google', github: provider === 'github' } } })
      }
      if (url.pathname === '/auth/v1/authorize') {
        expect(url.searchParams.get('provider')).toBe(provider)
        expect(url.searchParams.get('redirect_to')).toBe(baseURL + '/signin')
        expect(url.searchParams.get('code_challenge_method')).toBe('s256')
        expect(url.searchParams.has('scopes')).toBe(false)
        challenge = url.searchParams.get('code_challenge')
        return intercept.fulfill({ status: 302, headers: { location: baseURL + '/signin?code=provider-fixture&next=' + encodeURIComponent(unauthorizedReturn) } })
      }
      if (url.pathname === '/auth/v1/token') {
        const body = request.postDataJSON()
        expect(url.searchParams.get('grant_type')).toBe('pkce')
        expect(body.auth_code).toBe('provider-fixture')
        expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(challenge)
        exchanged = true
        return intercept.fulfill({ json: { user: { ...user, identities: [{ provider }] }, provider_token: 'test-provider-token', access_token: 'test-oauth-access-token', refresh_token: 'test-oauth-refresh-token', expires_in: 3600 } })
      }
      if (url.pathname.endsWith('/logout')) return intercept.fulfill({ status: 204 })
      if (url.pathname.endsWith('/arnite_profiles')) return intercept.fulfill({ json: { display_name: 'OAuth fixture', role: 'commenter' } })
      if (url.pathname.endsWith('/arnite_account_acknowledgments')) {
        if (request.method() === 'POST') {
          expect(request.postDataJSON()).toEqual({ user_id: id, policy_version: '2026-12-14' })
          accepted = true
          return intercept.fulfill({ status: 201, body: '' })
        }
        return intercept.fulfill({ json: accepted ? [{ policy_version: '2026-12-14' }] : [] })
      }
      return intercept.abort()
    })
    await page.route(unauthorizedReturn + '**', (intercept) => {
      expect(intercept.request().url()).not.toContain(unauthorizedReturn)
      return intercept.abort()
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto((registration ? '/signup' : '/signin') + '?next=' + encodeURIComponent(unauthorizedReturn))
    const otherLabel = provider === 'google' ? 'GitHub' : 'Google'
    await expect(page.getByRole('button', { name: providerAction + otherLabel })).toHaveCount(0)
    if (registration) await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
    await expect(page.getByText(/Last used on this browser/)).toHaveCount(0)
    await page.getByRole('button', { name: providerAction + label }).click()
    await expect(page.getByRole('heading', { name: 'Review the account policies' })).toBeVisible()
    await expect(page).toHaveURL(baseURL + '/account')
    expect(exchanged).toBe(true)
    expect(accepted).toBe(false)
    await page.getByRole('checkbox', { name: /I agree to the Terms of Use/ }).check()
    await page.getByRole('button', { name: 'Agree and continue' }).click()
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
    expect(accepted).toBe(true)
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByText('Last used on this browser: ' + label)).toBeVisible()
    expect(await page.evaluate(() => localStorage.getItem('arnite.last-sign-in.v1'))).toBe(provider)
  })
}

test('disabled or failed provider settings do not block password sign-in and can be retried', async ({ page }) => {
  let settingsAvailable = false
  await page.route(api + '/auth/v1/settings', (intercept) => {
    if (!settingsAvailable) return intercept.fulfill({ status: 503, json: {} })
    return intercept.fulfill({ json: { external: { google: 'true', github: false } } })
  })
  await page.goto('/signin')
  await expect(page.getByText('Couldn’t check social sign-in.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled()
  settingsAvailable = true
  await page.getByRole('button', { name: 'Check social sign-in again' }).click()
  await expect(page.getByText('Email and password are the available sign-in method.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Check social sign-in again' })).toHaveCount(0)
})

test('provider cancellation returns to a clean sign-in URL', async ({ page, baseURL }) => {
  await page.route(api + '/auth/v1/settings', (intercept) => intercept.fulfill({ json: { external: { google: true, github: true } } }))
  await page.addInitScript(() => {
    localStorage.setItem('arnite.last-sign-in.v1', 'email')
    sessionStorage.setItem('arnite.pending-social-sign-in.v1', JSON.stringify({ provider: 'github', at: Date.now() }))
  })
  const errorUrl = '/signin?error=access_denied&error_description=provider-response'
  await page.goto(errorUrl)
  await expect(page.getByRole('alert')).toContainText('This link couldn’t be opened')
  await expect(page).toHaveURL(baseURL + '/signin')
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled()
  await expect(page.getByText('Last used on this browser: Email and password')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('arnite.pending-social-sign-in.v1'))).toBeNull()
})

test('top-level production and local-development return URLs do not trust redirects or preview hosts', () => {
  const ok = { secureContext: true }
  const canonical = 'https://www.arnite.me'
  expect(providerReturnUrl(canonical, ok)).toBe(canonical + '/signin')
  expect(providerReturnUrl(canonical, { ...ok, embedded: true })).toBeNull()
  expect(providerReturnUrl(canonical + '/page?next=1', ok)).toBeNull()
  expect(providerReturnUrl('https://arnite.me', ok)).toBeNull()
  expect(providerReturnUrl('https://preview.vercel.app', ok)).toBeNull()
  expect(providerReturnUrl('http://127.0.0.1:4173', ok)).toBeNull()
  expect(providerReturnUrl('http://127.0.0.1:4173', { ...ok, localDevelopment: true })).toBe('http://127.0.0.1:4173/signin')
  const redirectTo = canonical + '/signin'
  const query = new URLSearchParams({ provider: 'google', redirect_to: redirectTo,
    code_challenge_method: 's256', code_challenge: 'Z'.repeat(43) })
  const options = { apiUrl: api, provider: 'google', redirectTo }
  const make = (host, path) => host + path + '?' + query
  expect(validateProviderStart(make(api, '/auth/v1/authorize'), options)).toBeTruthy()
  expect(validateProviderStart(make('https://unrelated.test', '/auth/v1/authorize'), options)).toBeNull()
  expect(validateProviderStart(make(api, '/other'), options)).toBeNull()
  expect(validateProviderStart(make(api, '/auth/v1/authorize') + '&redirect_to=https://unrelated.test/', options)).toBeNull()
  expect(validateProviderStart(make(api, '/auth/v1/authorize') + '&next=https://unrelated.test', options)).toBeNull()
  query.set('code_challenge_method', 'plain')
  expect(validateProviderStart(make(api, '/auth/v1/authorize'), options)).toBeNull()
})
test('creating an account through a provider requires policy consent', async ({ page }) => {
  await page.route(api + '/auth/v1/settings', route => route.fulfill({ json:{external:{google:true, github:true}} }))
  await page.goto('/signup')
  const google = page.getByRole('button', { name:'Continue with Google' })
  await expect(google).toBeDisabled()
  await page.getByRole('checkbox', { name:/I agree to the Terms of Use/ }).check()
  await expect(google).toBeEnabled()
  await expect(page.getByRole('button', { name:'Continue with GitHub' })).toBeEnabled()
})
