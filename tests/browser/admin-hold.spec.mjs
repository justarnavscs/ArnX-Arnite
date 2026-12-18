import { expect, test } from '@playwright/test'

const fixture = {
  id: 'aba47991-bc9d-0d8b-a18f-7ef27e3cde24',
  email: 'hold-control-fixture@example.test',
  aud: 'authenticated', app_metadata: {}, user_metadata: {},
}
async function account(page, role = 'admin') {
  await page.route('https://arnite-test.example/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: {
      user: fixture, access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600,
    } })
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles')) return route.fulfill({
      json: url.searchParams.has('id') ? { role, display_name: 'Hold control fixture' } : [],
    })
    return route.fulfill({ json: [] })
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(fixture.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-admin-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

const hold = (page) => page.getByRole('button', { name: 'Open admin panel', exact: true })
async function midpoint(control) {
  await control.scrollIntoViewIfNeeded()
  const rect = await control.boundingBox()
  if (!rect) throw new Error('Missing hold button')
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

test('desktop shows filling, rejects brief and moved presses, and routes once on release', async ({ page }) => {
  await account(page)
  const button = hold(page)
  const historyBefore = await page.evaluate(() => history.length)
  await button.click()
  await expect(page).toHaveURL(/\/account$/)
  await expect(button).toHaveAttribute('data-hold-phase', 'idle')
  const { x, y } = await midpoint(button)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(button).toHaveAttribute('data-hold-phase', 'holding')
  await page.mouse.move(x + 30, y)
  await expect(button).toHaveAttribute('data-hold-phase', 'idle')
  await page.mouse.up()
  await expect(page).toHaveURL(/\/account$/)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(button).toHaveAttribute('data-hold-phase', 'holding')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(button).toHaveAttribute('data-hold-phase', 'idle')
  await page.mouse.up()
  await expect(page).toHaveURL(/\/account$/)
  await page.mouse.down()
  await expect(button).toHaveAttribute('data-hold-phase', 'armed')
  await expect(button.getByText('Release to open')).toBeVisible()
  await expect(button.locator('.admin-hold__fill')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)')
  await expect(page).toHaveURL(/\/account$/)
  await page.mouse.up()
  await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
  expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1)
})

test('touch scroll cancels without capturing the page; a stable touch hold works on release', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 620 }, hasTouch: true, isMobile: true })
  try {
    const page = await context.newPage()
    await account(page, 'owner')
    const button = hold(page)
    let point = await midpoint(button)
    const startScroll = await page.evaluate(() => scrollY)
    const cdp = await context.newCDPSession(page)
    const touch = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
    await touch('touchStart', point)
    await expect(button).toHaveAttribute('data-hold-phase', 'holding')
    for (const delta of [16, 38, 75, 130]) await touch('touchMove', { x: point.x, y: point.y - delta })
    await touch('touchEnd')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(startScroll + 20)
    await expect(button).toHaveAttribute('data-hold-phase', 'idle')
    await expect(page).toHaveURL(/\/account$/)
    // A separate fresh document avoids an in-flight native fling consuming
    // the first tap of the next interaction.
    await page.reload()
    point = await midpoint(button)
    await touch('touchStart', point)
    await expect(button).toHaveAttribute('data-hold-phase', 'armed')
    await expect(page).toHaveURL(/\/account$/)
    await touch('touchEnd')
    await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
  } finally { await context.close() }
})

test('reduced motion has no fill animation; keyboard and a conventional link remain available', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await account(page)
  const button = hold(page)
  await expect(button.locator('.admin-hold__fill')).toHaveCSS('transition-property', 'none')
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
  await page.goBack()
  const fallback = page.getByRole('link', { name: 'Open admin panel without holding' })
  await fallback.click()
  await expect(page.getByRole('heading', { name: 'Admin panel' })).toBeVisible()
})

test('ordinary members have neither control and remain blocked on the direct route', async ({ page }) => {
  await account(page, 'viewer')
  await expect(hold(page)).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Open admin panel without holding' })).toHaveCount(0)
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
})
