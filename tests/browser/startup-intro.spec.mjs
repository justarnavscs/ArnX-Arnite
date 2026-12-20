import { expect, test } from '@playwright/test'

const intro = (page) => page.getByRole('dialog', { name: 'The Studio ArnX brand introduction' })

test('the original gold coin uses its historical logo, rotation and wordmark before revealing Arnite', async ({ page }) => {
  await page.goto('/')
  await expect(intro(page)).toBeVisible()
  const skip = intro(page).getByRole('button', { name: 'Skip', exact: true })
  await expect(skip).toBeFocused()
  await expect(intro(page).getByText('THE STUDIO ARNX', { exact: true })).toBeAttached()
  await expect(intro(page).getByText('Logic in every layer.', { exact: true })).toBeAttached()
  const faces = intro(page).locator('.startup-intro__face img')
  await expect(faces).toHaveCount(2)
  await expect(faces.first()).toHaveAttribute('src', /startup-coin[^/]*\.webp$/)
  expect(await faces.last().getAttribute('src')).toBe(await faces.first().getAttribute('src'))
  await expect.poll(() => intro(page).locator('.startup-intro__face img').first().evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
  const motion = await intro(page).locator('.startup-intro__coin-spin').evaluate(spin => ({
    timing: getComputedStyle(spin).animationDuration,
    frames: spin.getAnimations()[0].effect.getKeyframes().map(frame => frame.transform),
  }))
  expect(motion.timing).toBe('1.95s')
  expect(motion.frames).toEqual([
    'rotateY(58deg) rotateZ(-3deg)',
    'rotateY(378deg) rotateZ(1deg)',
    'rotateY(690deg) rotateZ(-1deg)',
    'rotateY(720deg) rotateZ(0deg)',
  ])
  await page.keyboard.press('Escape')
  await expect(intro(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Arnav Agarwal', level: 1 })).toBeVisible()
})

test('on mobile the intro can be skipped, plays again on reload, and dismisses itself', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/')
  await expect(intro(page)).toBeVisible()
  const skip = intro(page).getByRole('button', { name: 'Skip', exact: true })
  expect((await skip.boundingBox()).height).toBeGreaterThanOrEqual(44)
  await skip.click()
  await expect(intro(page)).toHaveCount(0)
  await page.reload()
  await expect(intro(page)).toBeVisible()
  await expect(intro(page)).toHaveCount(0, { timeout: 5000 })
  await expect(page.getByRole('heading', { name: 'Arnav Agarwal', level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeEnabled()
})

for (const preference of ['system', 'Arnite setting']) {
  test(`the ${preference} reduced-motion preference shows a brief still coin`, async ({ page }) => {
    if (preference === 'system') await page.emulateMedia({ reducedMotion: 'reduce' })
    else await page.addInitScript(() => localStorage.setItem('arnite.display.v1', '{"reduced":true}'))
    // Install a frozen clock before navigation to inspect the 350ms state without CI races.
    const now = new Date()
    await page.clock.install({ time: now })
    await page.clock.pauseAt(new Date(now.getTime() + 1000))
    await page.goto('/')
    await expect(intro(page)).toBeVisible()
    await expect(intro(page).locator('.startup-intro__coin-spin')).toHaveCSS('animation-name', 'none')
    await expect(intro(page).locator('.startup-intro__brand')).toHaveCSS('opacity', '1')
    await page.clock.fastForward(351)
    await expect(intro(page)).toHaveCount(0)
  })
}

test('the startup intro does not cover the existing settings or sign-in flows', async ({ page }) => {
  for (const path of ['/settings', '/signin']) {
    await page.goto(path)
    await expect(page.locator('h1')).toBeVisible()
    await expect(page.locator('.startup-intro')).toHaveCount(0)
  }
})

test('if the original art is unavailable the portfolio stays usable without a substitute', async ({ page }) => {
  await page.route('**/startup-coin*.webp', route => route.abort())
  await page.goto('/')
  await expect(page.locator('.startup-intro')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Arnav Agarwal', level: 1 })).toBeVisible()
})

test('the optimized coin preserves every decoded RGBA channel', async ({ page }) => {
  await page.goto('/')
  const source = await intro(page).locator('.startup-intro__face img').first().getAttribute('src')
  const checked = await page.evaluate(async (optimized) => {
    const read = async (url) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const painter = canvas.getContext('2d')
      painter.drawImage(img, 0, 0)
      return { width: canvas.width, height: canvas.height, rgba: painter.getImageData(0, 0, canvas.width, canvas.height).data }
    }
    const [a, b] = await Promise.all([read('/logo.png'), read(optimized)])
    return { width: b.width, height: b.height,
      exact: a.width === b.width && a.height === b.height && a.rgba.every((value, i) => value === b.rgba[i]) }
  }, source)
  expect(checked).toEqual({ width: 1024, height: 1024, exact: true })
})
