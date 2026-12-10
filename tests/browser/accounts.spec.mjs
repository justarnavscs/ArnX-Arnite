import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

const authEmulator = 'http://127.0.0.1:9099/emulator/v1/projects/demo-arnite'
const initialPassword = 'Arnite-test-1234!'
const changedPassword = 'Arnite-test-5678!'

async function emailLink(request, email, requestType) {
  const response = await request.get(`${authEmulator}/oobCodes`)
  expect(response.ok()).toBe(true)
  const { oobCodes } = await response.json()
  const action = oobCodes.find((code) => code.email === email && code.requestType === requestType)
  expect(action, `Expected a ${requestType} email for the test account`).toBeTruthy()
  return new URL(action.oobLink)
}

test('register, verify, edit a profile, persist a session, and recover a password', async ({ page, request }) => {
  const email = `member-${randomUUID()}@example.com`
  await page.goto('/signup')
  await page.getByLabel('Name', { exact: true }).fill('Test Member')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password (10+ characters)', { exact: true }).fill(initialPassword)
  await page.getByLabel('Confirm password').fill(initialPassword)
  await page.getByRole('button', { name: 'Create account' }).click()

  await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible()
  await expect(page.getByText('Verification email sent.')).toBeVisible()
  const verifyUrl = await emailLink(request, email, 'VERIFY_EMAIL')
  expect((await request.get(verifyUrl.href)).ok()).toBe(true)
  await page.getByRole('button', { name: 'I’ve verified my email' }).click()

  await expect(page).toHaveURL(/\/account$/)
  await expect(page.getByLabel('Display name')).toHaveValue('Test Member')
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

  await page.getByRole('link', { name: 'Forgot your password?' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText('If an account exists', { exact: false })).toBeVisible()
  const resetUrl = await emailLink(request, email, 'PASSWORD_RESET')
  const reset = await request.post('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=demo-arnite', {
    data: { oobCode: resetUrl.searchParams.get('oobCode'), newPassword: changedPassword },
  })
  expect(reset.ok()).toBe(true)

  await page.getByRole('link', { name: 'Back to sign in' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(initialPassword)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.')
  await page.getByLabel('Password').fill(changedPassword)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByLabel('Display name')).toHaveValue('Updated Member')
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
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
})

test('a Google-authenticated account gets a verified profile', async ({ page }) => {
  await page.goto('/signin')
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await page.evaluate(async (email) => {
    const testHelpers = await import('/tests/browser/google-emulator.mjs')
    await testHelpers.signInWithEmulatedGoogle(email)
  }, `google-${randomUUID()}@example.com`)
  await expect(page).toHaveURL(/\/account$/)
  await expect(page.getByLabel('Display name')).toHaveValue('Google Member')
})
