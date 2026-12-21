import { test, expect } from '@playwright/test'
import { featureDestination, featurePosition, featureSpring, featureVelocity } from '../../src/components/feature-motion.ts'

async function feature(page) {
  await page.goto('/')
  const skip = page.getByRole('button', { name: 'Skip', exact: true })
  await skip.click({ timeout: 1500 }).catch(() => {})
  await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
  const region = page.getByRole('complementary', { name: 'Featured work' })
  const viewport = region.locator('.spotlight-viewport')
  await viewport.scrollIntoViewIfNeeded()
  const box = await viewport.boundingBox()
  if (!box) throw new Error('Featured work is not laid out')
  return { region, viewport, box }
}
const presented = (region) => region.locator('.spotlight-track').evaluate((track) =>
  -Number.parseFloat(track.style.getPropertyValue('--feature-offset') || '0') / 100 || 0)
const active = (region) => region.locator('[data-feature-active]').getByRole('link')

test('projected flick uses recent velocity; the spring inherits speed and edges resist', () => {
  const samples = [{ time: 80, position: .05 }, { time: 130, position: .25 }]
  expect(featureVelocity(samples, 135)).toBe(4)
  expect(featureVelocity(samples, 230)).toBe(0)
  expect(featureDestination(.25, 4, 2)).toBe(1)
  expect(featureDestination(.25, 0, 2)).toBe(0)
  expect(featurePosition(-1, 2)).toBeGreaterThan(-.27)
  expect(featurePosition(1.2, 2)).toBe(1.2)
  expect(featureSpring(.25, 1, 4, 0)).toEqual({ position: .25, velocity: 4 })
  expect(featureSpring(.25, 1, 4, .6).position).toBeCloseTo(1, 2)
})

test('desktop drag tracks its grab offset; mid-flight grab reverses without jumping or opening a link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.clock.install({ time: new Date('2026-12-18T09:00:00Z') })
  const { region, box } = await feature(page)
  await page.clock.pauseAt(new Date('2026-12-18T09:02:00Z'))
  const y = box.y + box.height * .5
  const at = (ratio) => box.x + box.width * ratio
  await page.mouse.move(at(.83), y)
  await page.mouse.down()
  await page.mouse.move(at(.21), y)
  expect(await presented(region)).toBeCloseTo(.62, 2)
  const viewport = region.locator('.spotlight-viewport')
  await expect(viewport).toHaveAttribute('data-dragging', '')
  expect(await viewport.evaluate(node => node.style.getPropertyValue('--feature-tilt'))).toBe('-8deg')
  expect(await active(region).evaluate(node => getComputedStyle(node).transform)).toMatch(/^matrix3d\(/)
  await page.mouse.up()
  expect(await viewport.evaluate(node => node.style.getPropertyValue('--feature-tilt'))).toBe('')
  await page.clock.runFor(40)
  const inFlight = await presented(region)
  expect(inFlight).toBeGreaterThan(.62)
  expect(inFlight).toBeLessThan(1)
  await page.mouse.move(at(.18), y)
  await page.mouse.down()
  await page.clock.runFor(32)
  expect(await presented(region)).toBeCloseTo(inFlight, 4)
  await page.mouse.move(at(.84), y)
  expect(await presented(region)).toBeCloseTo(inFlight - .66, 2)
  await page.mouse.up()
  await page.clock.runFor(750)
  await expect(active(region)).toHaveAttribute('href', '#shopx-trp')
  expect(new URL(page.url()).hash).toBe('')
  await active(region).click()
  await expect(page).toHaveURL(/#shopx-trp$/)
})

test('touch cancels safely and vertical movement scrolls the page', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await context.newPage()
    const { region, viewport } = await feature(page)
    const cdp = await context.newCDPSession(page)
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] })
    const point = async () => {
      const box = await viewport.boundingBox()
      return { x: box.x + box.width * .84, y: box.y + box.height * .56, width: box.width }
    }
    let { x, y, width } = await point()
    await touch('touchStart', x, y)
    await touch('touchMove', x - width * .5, y)
    await expect.poll(() => presented(region)).toBeGreaterThan(.4)
    await expect(viewport).toHaveAttribute('data-dragging', '')
    expect(await viewport.evaluate(node => node.style.getPropertyValue('--feature-tilt'))).toBe('-8deg')
    await touch('touchCancel')
    expect(await viewport.evaluate(node => node.style.getPropertyValue('--feature-tilt'))).toBe('')
    await expect.poll(() => presented(region)).toBe(0)
    await expect(active(region)).toHaveAttribute('href', '#shopx-trp')
    const startY = await page.evaluate(() => scrollY)
    ;({ x, y } = await point())
    await touch('touchStart', x - 50, y)
    for (const delta of [12, 40, 80, 130, 190]) await touch('touchMove', x - 50, y - delta)
    await touch('touchEnd')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(startY + 30)
    await expect(active(region)).toHaveAttribute('href', '#shopx-trp')
    expect(new URL(page.url()).hash).toBe('')
  } finally { await context.close() }
})

// Use a fresh touch page: immediately touching a flinging document is allowed
// to stop native momentum first, rather than starting a carousel gesture.
test('a horizontal touch drag changes card without activating the link', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  try {
    const page = await context.newPage()
    const { region, box } = await feature(page)
    const cdp = await context.newCDPSession(page)
    const x = box.x + box.width * .84
    const y = box.y + box.height * .56
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (const ratio of [.12, .34, .62]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - box.width * ratio, y }] })
    }
    await expect.poll(() => presented(region)).toBeGreaterThan(.5)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(region.getByRole('status')).toContainText('2 of 3')
    expect(new URL(page.url()).hash).toBe('')
  } finally { await context.close() }
})

test('arrow controls and focus work without motion, and reduced gestures change only on release', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { region, box } = await feature(page)
  await active(region).focus()
  await page.keyboard.press('ArrowRight')
  await expect(region.getByRole('status')).toContainText('2 of 3')
  await expect(active(region)).toBeFocused()
  await expect(region.getByRole('link')).toHaveCount(1)
  expect(await presented(region)).toBe(1)
  await region.getByRole('button', { name: 'Previous feature' }).click()
  await expect(active(region)).toHaveAttribute('href', '#shopx-trp')
  const y = box.y + box.height * .5
  await page.mouse.move(box.x + box.width * .82, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .22, y)
  expect(await presented(region)).toBe(0)
  expect(await region.locator('.spotlight-viewport').evaluate(node => node.style.getPropertyValue('--feature-tilt'))).toBe('')
  await expect(active(region)).toHaveCSS('transform', 'none')
  await page.mouse.up()
  await expect(region.getByRole('status')).toContainText('2 of 3')
  expect(await presented(region)).toBe(1)
})

test('hero compresses only while pressed and respects both reduced-motion preferences', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 })
  await feature(page)
  const cta = page.getByRole('link', { name: 'Explore My Work', exact: true })
  await cta.scrollIntoViewIfNeeded()
  const box = await cta.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  async function pressAndCancel(scale) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await expect(cta).toHaveAttribute('data-glass-press', /down|held/)
    await expect(cta).toHaveCSS('scale', scale)
    await page.mouse.move(8, 8)
    await page.mouse.up()
    await expect(cta).not.toHaveAttribute('data-glass-press')
  }
  await pressAndCancel('0.975 0.93')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await pressAndCancel('none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => document.documentElement.classList.add('pref-reduced'))
  await pressAndCancel('none')
})

test('fine pointer hover adds depth only while on the selected card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  const { region } = await feature(page)
  const card = active(region)
  await expect(card).toHaveCSS('transform', 'none')
  await card.hover()
  await expect.poll(() => card.evaluate(node => getComputedStyle(node).transform)).toMatch(/^matrix3d\(/)
  await page.mouse.move(4, 4)
  await expect(card).toHaveCSS('transform', 'none')
})
