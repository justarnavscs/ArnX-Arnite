import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const api = 'https://arnite-test.example'
const ownerId = '41fc4085-ad5f-4040-a161-4b787bb43f67'
const factorId = '153abcad-81ad-4c6d-bc9f-3976451c9c16'
const challengeId = '718cae12-84f1-45d3-b87a-2865638386c2'
const email = 'test-owner@example.test'
const testCode = '123456'
const sampleSetupKey = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ723456'
const svg = '<svg width="48" height="48" xmlns="http://www.w3.org/2000/svg"><rect x="8" y="8" width="1" height="1" style="fill:black;stroke:none" /></svg>'
const factor = { id: factorId, factor_type: 'totp', status: 'verified', friendly_name: 'Test authenticator' }
const encode = (input) => Buffer.from(JSON.stringify(input)).toString('base64url')

async function mockOwnerAuth(page, { role = 'owner', alreadyEnrolled = false, enrollDisabled = false,
  realElevation = true, wrongSignature = false } = {}) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const alt = wrongSignature ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey : null
  const kid = randomUUID()
  const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig', key_ops: ['verify'] }
  let factors = alreadyEnrolled ? [factor] : []
  const user = () => ({ id: ownerId, email, role: 'authenticated', aud: 'authenticated', factors })
  const token = (aal) => {
    const now = Math.floor(Date.now() / 1000)
    const unsigned = encode({ typ: 'JWT', alg: 'ES256', kid }) + '.' + encode({
      iss: api + '/auth/v1', sub: ownerId, aud: 'authenticated', role: 'authenticated',
      session_id: ownerId, iat: now, exp: now + 3600, aal,
    })
    const sig = createSign('SHA256').update(unsigned)
      .sign({ key: alt ?? keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    return { access_token: unsigned + '.' + sig, refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'bearer', user: user() }
  }
  const writes = []
  await page.route(api + '/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const fail = (code) => route.fulfill({ status: 400, json: { error_code: code, msg: 'Fixture rejected' } })
    if (path === '/auth/v1/.well-known/jwks.json') return route.fulfill({ json: { keys: [jwk] } })
    if (path === '/auth/v1/settings') return route.fulfill({ json: { external: {} } })
    if (path === '/auth/v1/token') return route.fulfill({ json: token('aal1') })
    if (path === '/auth/v1/user') return route.fulfill({ json: user() })
    if (path === '/auth/v1/logout') return route.fulfill({ status: 204 })
    if (path === '/auth/v1/factors') {
      writes.push('enroll')
      expect(request.postDataJSON()).toMatchObject({ factor_type: 'totp', issuer: 'Arnite' })
      if (enrollDisabled) return fail('mfa_totp_enroll_not_enabled')
      factors = [{ ...factor, status: 'unverified' }]
      return route.fulfill({ json: { id: factorId, type: 'totp', totp: { qr_code: svg, secret: sampleSetupKey } } })
    }
    if (path === '/auth/v1/factors/' + factorId + '/challenge') {
      writes.push('challenge')
      return route.fulfill({ json: { id: challengeId, type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 60 } })
    }
    if (path === '/auth/v1/factors/' + factorId + '/verify') {
      writes.push('verify')
      const body = request.postDataJSON()
      expect(body.challenge_id).toBe(challengeId)
      if (body.code !== testCode) return fail('mfa_verification_failed')
      factors = [factor]
      return route.fulfill({ json: token(realElevation ? 'aal2' : 'aal1') })
    }
    if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Fixture owner', role } })
    if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    return route.abort()
  })
  return writes
}

async function logIn(page) {
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('Synthetic-owner-password-25!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

async function openSettings(page) {
  await page.getByRole('button', { name: 'Manage authenticator app' }).click()
}

async function submitCode(page, code) {
  await page.getByLabel('Six-digit authenticator code').fill(code)
  await page.getByRole('button', { name: 'Verify authenticator code' }).click()
}

test('owner pairs an authenticator app and verifies only a signed AAL2 session', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const writes = await mockOwnerAuth(page)
  await logIn(page)
  expect(writes).toEqual([])
  await openSettings(page)
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click()
  const qr = page.getByRole('img', { name: 'Scan in your authenticator app' })
  await expect(qr).toBeVisible()
  expect(await qr.evaluate((element) => element.complete && element.naturalWidth > 0)).toBe(true)
  await expect(page.getByRole('button', { name: 'Verify authenticator code' })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await submitCode(page, '654321')
  await expect(page.getByRole('alert')).toContainText('That code wasn’t accepted')
  await expect(page.getByLabel('Six-digit authenticator code')).toHaveValue('')
  await submitCode(page, testCode)
  await expect(page.getByRole('status')).toContainText('Authenticator app added. Two-step verification is confirmed')
  await expect(page.getByText('This browser session is verified at the higher assurance level.')).toBeVisible()
  await expect(qr).toHaveCount(0)
  expect(writes).toEqual(['enroll', 'challenge', 'verify', 'challenge', 'verify'])
  expect(await page.evaluate(({ fixtureKey, fixtureCode }) => {
    const haystack = [...Object.values(localStorage), ...Object.values(sessionStorage)].join('|')
    return haystack.includes(fixtureKey) || haystack.includes(fixtureCode)
  }, { fixtureKey: sampleSetupKey, fixtureCode: testCode })).toBe(false)
})

test('existing authenticator uses a challenge, not enrollment, and requires confirmed AAL2', async ({ page }) => {
  const writes = await mockOwnerAuth(page, { alreadyEnrolled: true, realElevation: false })
  await logIn(page)
  await openSettings(page)
  await page.getByRole('button', { name: 'Verify this browser' }).click()
  await submitCode(page, testCode)
  await expect(page.getByRole('alert')).toContainText('couldn’t confirm two-step verification for this session')
  await expect(page.getByRole('button', { name: 'Verify this browser' })).toBeVisible()
  await expect(page.getByText('This browser session is verified at the higher assurance level.')).toHaveCount(0)
  expect(writes).toEqual(['challenge', 'verify'])
})

test('member account has no owner authenticator controls', async ({ page }) => {
  const writes = await mockOwnerAuth(page, { role: 'user' })
  await logIn(page)
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toHaveCount(0)
  expect(writes).toEqual([])
})

test('disabled enrollment leaves regular account access intact', async ({ page }) => {
  const writes = await mockOwnerAuth(page, { enrollDisabled: true })
  await logIn(page)
  await openSettings(page)
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click()
  await expect(page.getByRole('alert')).toContainText('Setting up authenticator apps isn’t available on Arnite right now')
  await expect(page.getByRole('button', { name: 'Save profile' })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Scan in your authenticator app' })).toHaveCount(0)
  expect(writes).toEqual(['enroll'])
})

test('an invalid signed session cannot start an owner authenticator change', async ({ page }) => {
  const writes = await mockOwnerAuth(page, { wrongSignature: true })
  await logIn(page)
  await openSettings(page)
  await expect(page.getByRole('button', { name: 'Retry authenticator status' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set up an authenticator app' })).toHaveCount(0)
  expect(writes).toEqual([])
})
