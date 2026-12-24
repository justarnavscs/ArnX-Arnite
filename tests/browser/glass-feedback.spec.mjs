import { test, expect } from '@playwright/test'

async function home(page) {
  await page.goto('/')
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  await skip.waitFor({ state: 'visible', timeout: 2800 }).catch(() => {})
  // Reduced motion may finish between discovery and the click. Waiting for
  // the real modal to close keeps the next action from racing its timer.
  await skip.click({ timeout: 1200 }).catch(() => {})
  await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
  await expect(page.locator('nav.desk-nav')).toBeAttached()
}

test('nearby pointer light tracks toward toolbar without moving hit target', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await home(page)
  await expect(page.locator('.topbar')).toHaveCSS('backdrop-filter', /blur\(/)
  const install = page.getByRole('link', { name: 'Install Arnite', exact: true })
  const box = await install.boundingBox()
  expect(box).not.toBeNull()
  const y = box.y + box.height / 2
  // To begin, the mouse is above this control and still inside the bar.
  await page.mouse.move(box.x + box.width / 2, box.y - 7)
  await expect(install).toHaveAttribute('data-glass-lit', '')
  const first = await install.evaluate((element) => element.style.getPropertyValue('--glass-x'))
  await page.mouse.move(box.x + box.width * .75, y)
  await expect.poll(() => install.evaluate((element) => element.style.getPropertyValue('--glass-x'))).not.toBe(first)
  expect(await install.boundingBox()).toEqual(box)
  await page.mouse.move(12, 250)
  await expect(install).not.toHaveAttribute('data-glass-lit')
  await page.keyboard.press('Tab')
  await install.focus()
  await expect(install).toBeFocused()
  await expect(install).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/install$/)
})

test('Android-sized touch hold brightens feedback without opening until release; cancel clears it', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await context.newPage()
    await home(page)
    await expect(page.locator('.topbar')).toHaveCSS('backdrop-filter', 'none')
    const nav = page.getByRole('button', { name: 'Open navigation' })
    const box = await nav.boundingBox()
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await expect(nav).toHaveAttribute('data-glass-press', 'held')
    expect(await nav.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('arnite-press-edge')
    await expect(nav).toHaveAttribute('aria-expanded', 'false')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await expect(nav).not.toHaveAttribute('data-glass-press')
    expect(await nav.evaluate(el => getComputedStyle(el, '::after').content)).toBe('none')
    await expect(nav).toHaveAttribute('aria-expanded', 'false')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await expect(nav).toHaveAttribute('data-glass-press', 'held')
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const close = page.getByRole('button', { name: 'Close navigation' })
    await expect(close).toHaveAttribute('aria-expanded', 'true')
    await expect(close).not.toHaveAttribute('data-glass-press')
    const menu = page.getByRole('navigation', { name: 'Portfolio' })
    await expect(menu).toBeVisible()
    await expect(menu).toHaveCSS('backdrop-filter', 'none')
    await menu.getByRole('link', { name: 'Books', exact: true }).tap()
    await expect(page).toHaveURL(/\/books\.html$/)
    await expect(page.locator('.phone-nav')).toHaveCount(0)
    await expect(page.getByRole('heading', {name:'Books by Arnav Agarwal'})).toBeInViewport()
    await expect(page.locator('.book-card')).toHaveCount(11)
  } finally { await context.close() }
})

test('reduced motion disables tracking but keeps press feedback; solid preference removes backdrop blur', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.addInitScript(() => localStorage.setItem('arnite.display.v1', '{"solid":true}'))
  await home(page)
  const install = page.getByRole('link', { name: 'Install Arnite', exact: true })
  await install.hover()
  await expect(install).not.toHaveAttribute('data-glass-lit')
  await page.mouse.down()
  await expect(install).toHaveAttribute('data-glass-press', 'held')
  await expect(install).toHaveCSS('scale', 'none')
  await page.mouse.move(12, 250)
  await page.mouse.up()
  await expect(install).not.toHaveAttribute('data-glass-press')
  await expect(page.locator('.topbar')).toHaveCSS('backdrop-filter', 'none')
  await expect(page.locator('#expertise article').first()).toHaveCSS('opacity', '1')
})

test('install waits visibly for the real browser prompt and preserves its result', async ({ page }) => {
  await page.goto('/install')
  await expect(page.getByRole('heading', { name: 'Install from your browser' })).toBeVisible()
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true })
    Object.defineProperty(event, 'prompt', { value: () => new Promise((resolve) => {
      window.addEventListener('test-dismiss-install', () => resolve({ outcome: 'dismissed' }), { once: true })
    }) })
    window.dispatchEvent(event)
  })
  await page.getByRole('button', { name: 'Install web app' }).click()
  const pending = page.getByRole('button', { name: 'Waiting for browser…' })
  await expect(pending).toBeDisabled()
  await expect(pending).toHaveAttribute('aria-busy', 'true')
  await page.evaluate(() => window.dispatchEvent(new Event('test-dismiss-install')))
  await expect(page.getByText('You can install later from your browser menu.')).toBeVisible()
  await expect(pending).toHaveCount(0)
})

test('narrow Android viewport has no page-level horizontal spill across public entry points', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true })
  try {
    const page = await context.newPage()
    for (const route of ['/', '/settings', '/install', '/signin', '/signup', '/forgot', '/verify',
      '/browser-notifications', '/notifications', '/privacy', '/terms', '/blog', '/projects/jarvis.html']) {
      const response = await page.goto(route)
      expect(response?.ok(), route).toBe(true)
      await expect(page.locator('h1').first(), route).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth), { message: route }).toBeLessThanOrEqual(1)
    }
    await home(page)
    await page.getByRole('button', { name: 'Open navigation' }).tap()
    const nav = page.getByRole('navigation', { name: 'Portfolio' })
    await expect(nav).toBeVisible()
    await nav.getByRole('link', { name: 'Settings', exact: true }).tap()
    await expect(page).toHaveURL(/\/settings$/)
  } finally { await context.close() }
})
