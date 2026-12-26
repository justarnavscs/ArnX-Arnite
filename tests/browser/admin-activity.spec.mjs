import { expect, test } from '@playwright/test'

async function signIn(page, role, read) {
  const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'staff@example.test', aud: 'authenticated' }
  await page.route('https://arnite-test.example/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/token')) {
      return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    }
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles')) {
      return route.fulfill({ json: url.searchParams.has('id') ? { role, display_name: 'Test staff' } : [] })
    }
    if (url.pathname.endsWith('/rpc/arnite_owner_notification_activity')) return read(route)
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
}

test('owner sees truthful sanitized notification history at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/push?view=health', route => route.fulfill({ json: { enabled: true, private_field: 'do-not-show' } }))
  await page.route('**/api/newsletter', route => route.fulfill({ json: { available: false } }))
  await signIn(page, 'owner', route => route.fulfill({ json: [
    { at: '2026-12-16T08:00:00.123Z', channel: 'browser', state: 'unconfirmed', attempted: null, endpoint: 'do-not-show' },
    { at: '2026-12-16T07:00:00.123Z', channel: 'newsletter', state: 'recorded', attempted: 3, accepted: 2, failed: 1, skipped: 0, pending: 0 },
  ] }))
  await page.getByRole('button',{name:'Notification activity',exact:true}).click()
  const section = page.getByRole('region', { name: 'Notification operations' })
  await expect(section.getByText('Configured', { exact: true })).toBeVisible()
  await expect(section.getByText('Not configured', { exact: true })).toBeVisible()
  await expect(section.getByText('Started, outcomes unconfirmed')).toBeVisible()
  await expect(section.getByText('Accepted by provider:', { exact: true })).toBeVisible()
  await expect(section.getByText(/reader saw the message/)).toBeVisible()
  await expect(section.getByText('do-not-show')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Email campaign sender' })).toHaveAttribute('href', '/newsletter-admin')
  await page.getByRole('button',{name:'Network blocks',exact:true}).click()
  await expect(page.getByRole('region', { name: 'Network blocks' }).getByRole('link', { name: /Manage IP blocks in Vercel/ })).toHaveAttribute('href', 'https://vercel.com/justarnavscs-projects/arnite/firewall/rules')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('admin directory access does not expose activity or call the owner RPC', async ({ page }) => {
  await signIn(page, 'admin', () => { throw new Error('non-owner invoked the owner RPC') })
  await page.getByRole('button',{name:'Users',exact:true}).click()
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Notification operations' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Email campaign sender' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Network blocks' })).toHaveCount(0)
})

test('owner sees independent errors rather than fake empty history or health', async ({ page }) => {
  await page.route('**/api/push?view=health', route => route.fulfill({ json: { strange: 'malformed' } }))
  await page.route('**/api/newsletter', route => route.fulfill({ status: 503, json: { error: 'unavailable' } }))
  await signIn(page, 'owner', route => route.fulfill({ status: 403, json: { message: 'unsanitized error', code: '42501' } }))
  await page.getByRole('button',{name:'Notification activity',exact:true}).click()
  const section = page.getByRole('region', { name: 'Notification operations' })
  await expect(section.getByText('Status unavailable', { exact: true })).toHaveCount(2)
  await expect(section.getByText(/Couldn’t load activity securely/)).toBeVisible()
  await expect(section.getByText(/No broadcast activity/)).toHaveCount(0)
  await expect(section.getByText(/unsanitized error/)).toHaveCount(0)
})
