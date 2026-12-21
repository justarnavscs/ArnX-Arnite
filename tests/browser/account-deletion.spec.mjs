import { expect, test } from '@playwright/test'

const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
const intentId = '10000000-0000-4000-8000-000000000001'
const proofId = '10000000-0000-4000-8000-000000000002'
const email = 'synthetic-member@example.test'
const user = { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} }

async function openAccount(page, role, finalizeResponse) {
  const inputs = []
  const session = { user, access_token: 'synthetic-access-token', refresh_token: 'synthetic-refresh-token', expires_in: 3600 }
  await page.route('https://arnite-test.example/**', route => {
    const { pathname } = new URL(route.request().url())
    if (pathname.endsWith('/token')) return route.fulfill({ json: session })
    if (pathname.endsWith('/user')) return route.fulfill({ json: { user } })
    if (pathname.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Synthetic member', role } })
    if (pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    return route.abort()
  })
  await page.route('**/api/account-deletion', async route => {
    const request = route.request()
    expect(request.method()).toBe('POST')
    expect(request.headers().authorization).toBe('Bearer synthetic-access-token')
    const input = request.postDataJSON()
    inputs.push(input)
    if (input.action === 'start') return route.fulfill({ json: { intentId } })
    if (input.action === 'verify') return route.fulfill({ json: { proofId } })
    return finalizeResponse(route)
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill('Synthetic-password!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
  return inputs
}

test('account deletion UI is hidden unless explicitly enabled', async ({ page }) => {
  test.skip(process.env.VITE_ARNITE_ACCOUNT_DELETION === 'true', 'This check uses the default disabled build')
  const inputs = await openAccount(page, 'commenter', route => route.abort())
  await expect(page.getByRole('heading', { name: 'Delete account' })).toHaveCount(0)
  expect(inputs).toEqual([])
})

test.describe('synthetic enabled deletion UI', () => {
  test.skip(process.env.VITE_ARNITE_ACCOUNT_DELETION !== 'true', 'Enable this lane only in an isolated local test')
  test('shows scope and hold, requires step-up and exact confirmation, and reports success only once', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const inputs = await openAccount(page, 'commenter', route => route.fulfill({ json: { deleted: true } }))
    await page.getByRole('button', { name: 'Review account deletion' }).click()
    await expect(page.getByText(/same verified email or GitHub identity for 30 days/)).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect(inputs).toEqual([])
    await page.getByRole('button', { name: 'Review account deletion' }).click()
    await page.getByRole('button', { name: 'Verify with authenticator' }).click()
    await page.getByLabel('Authenticator code').fill('12345')
    await expect(page.getByRole('button', { name: 'Verify code' })).toBeDisabled()
    await page.getByLabel('Authenticator code').fill('123456')
    await page.getByRole('button', { name: 'Verify code' }).click()
    const deleteButton = page.getByRole('button', { name: 'Permanently delete my account' })
    await expect(deleteButton).toBeDisabled()
    await page.getByLabel('Confirmation').fill('DELETE')
    await deleteButton.click()
    await expect(page.getByText('Your account was deleted.')).toBeVisible()
    expect(inputs).toEqual([
      { action: 'start' },
      { action: 'verify', intentId, code: '123456' },
      { action: 'finalize', proofId, confirm: 'DELETE' },
    ])
  })
  test('does not show a deletion control to staff', async ({ page }) => {
    const inputs = await openAccount(page, 'admin', route => route.abort())
    await expect(page.getByRole('heading', { name: 'Delete account' })).toHaveCount(0)
    expect(inputs).toEqual([])
  })
  test('does not retry an ambiguous delete or claim success', async ({ page }) => {
    const inputs = await openAccount(page, 'viewer', route => route.abort())
    await page.getByRole('button', { name: 'Review account deletion' }).click()
    await page.getByRole('button', { name: 'Verify with authenticator' }).click()
    await page.getByLabel('Authenticator code').fill('123456')
    await page.getByRole('button', { name: 'Verify code' }).click()
    await page.getByLabel('Confirmation').fill('DELETE')
    await page.getByRole('button', { name: 'Permanently delete my account' }).click()
    await expect(page.getByText(/Deletion wasn’t confirmed/)).toBeVisible()
    await expect(page.getByText('Your account was deleted.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Permanently delete my account' })).toHaveCount(0)
    expect(inputs.filter(input => input.action === 'finalize')).toHaveLength(1)
  })
})
