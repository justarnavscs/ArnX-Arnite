import { expect, test } from '@playwright/test'

test('a signed-in user has a private account icon and a guest still has the mobile sign-in link', async ({ page, context }) => {
  const id = '58309e3f-58ea-49b0-9df5-cc7ff75c6211'
  const storageKey = 'sb-arnite-test-auth-token'
  const session = {
    user: {
      id, email: 'homepage-fixture@example.com', aud: 'authenticated', role: 'authenticated',
      app_metadata: {}, user_metadata: { avatar_url: 'https://tracker.example/avatar' },
    },
    access_token: 'homepage-test-access', refresh_token: 'homepage-test-refresh', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  }
  const avatarRequests = []
  await context.route('https://tracker.example/**', route => {
    avatarRequests.push(route.request().url())
    return route.abort()
  })
  await context.route('https://arnite-test.example/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Test Member', role: 'user' } })
    if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (path.endsWith('/logout')) return route.fulfill({ json: {} })
    return route.fulfill({ json: [] })
  })
  await page.setViewportSize({ width: 320, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.addInitScript(({ key, seededSession }) => {
    if (!localStorage.getItem('homepage-account-test-seeded')) {
      localStorage.setItem(key, JSON.stringify(seededSession))
      localStorage.setItem('homepage-account-test-seeded', 'yes')
    }
  }, { key: storageKey, seededSession: session })

  await page.goto('/')
  const account = page.getByRole('link', { name: 'Your account' })
  await expect(account).toBeVisible()
  await expect(account).toHaveAttribute('href', '/account')
  const box = await account.boundingBox()
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.x + box.width).toBeLessThanOrEqual(320)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  const menu = page.getByRole('navigation', { name: 'Portfolio' })
  await expect(menu.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'Settings' })).toBeVisible()
  expect(avatarRequests).toEqual([])

  const accountPage = await context.newPage()
  await accountPage.goto(new URL('/account', page.url()).href)
  await accountPage.getByRole('button', { name: 'Sign out' }).click()
  await expect(account).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/signin')
})
