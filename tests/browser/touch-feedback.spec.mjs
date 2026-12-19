import { test, expect } from '@playwright/test'

test('vibration is opt-in for real touch, not a scripted or keyboard action', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch:true, reducedMotion:'reduce' })
  await context.addInitScript(() => {
    Object.defineProperty(window, 'arniteVibrationCalls', { value: [], configurable: true })
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: n => {
      window.arniteVibrationCalls.push(n)
      return true
    }})
  })
  const page=await context.newPage()
  const pulses=()=>page.evaluate(()=>window.arniteVibrationCalls)
  try {
    await page.goto('/settings')
    const vibration=page.getByRole('switch',{name:'Vibration feedback'})
    await expect(vibration).not.toBeChecked()
    await vibration.check()
    await expect(vibration).toBeChecked()
    await expect(page.locator('html')).toHaveClass(/\bpref-haptics\b/)
    await page.goto('/')
    await expect(page.locator('html')).toHaveClass(/\bpref-haptics\b/)
    await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
    const menu=page.getByRole('button',{name:'Open navigation'})
    await menu.evaluate(node=>node.dispatchEvent(new PointerEvent('click',{bubbles:true,pointerType:'touch'})))
    const close=page.getByRole('button',{name:'Close navigation'})
    await close.press('Enter')
    expect(await pulses()).toEqual([])
    await menu.tap()
    await expect(close).toBeVisible()
    await expect.poll(pulses).toEqual([12])
    await page.goto('/settings')
    await expect(vibration).toBeChecked()
    await vibration.uncheck()
    await page.goto('/')
    await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
    await menu.tap()
    await expect(close).toBeVisible()
    expect(await pulses()).toEqual([])
  } finally { await context.close() }
})

test('unsupported browser keeps visual controls without offering vibration', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: undefined })
  })
  await page.goto('/settings')
  await expect(page.getByRole('switch',{name:'Vibration feedback'})).toHaveCount(0)
  await expect(page.getByText(/Visual feedback is still available/)).toBeVisible()
})
