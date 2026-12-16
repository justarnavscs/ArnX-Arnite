import { test, expect } from '@playwright/test'

test('appearance settings persist, reset independently and never request ads by default', async ({ page }) => {
  const outbound = []
  await page.route('https://**', route => { outbound.push(route.request().url()); return route.abort() })
  await page.setViewportSize({width: 320, height: 760})
  await page.goto('/')
  await page.getByRole('button', { name: 'Next feature' }).click()
  await expect(page.locator('.spotlight')).toContainText('JARVIS')
  await page.getByRole('link', {name:'Settings',exact:true}).first().click()
  const toggle = label => page.getByRole('switch',{name:label})
  for (const name of ['Reduce motion','Reduce transparency','Larger text','Higher contrast']) await toggle(name).click()
  await page.reload()
  await expect(toggle('Reduce motion')).toBeChecked()
  await expect(toggle('Allow Google ads')).not.toBeChecked()
  await page.getByRole('link',{name:'Portfolio',exact:true}).click()
  await expect(page.locator('html')).toHaveClass(/pref-large/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.goto('/settings')
  await page.getByRole('button',{name:'Reset appearance'}).click()
  await expect(toggle('Larger text')).not.toBeChecked()
  expect(outbound.filter(url => !url.startsWith('https://arnite-test.example/'))).toEqual([])
})

test('install links point at the release and browser prompts require user interaction', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link',{name:'Install Arnite'}).click()
  await expect(page.getByRole('link',{name:'Download APK'})).toHaveAttribute('href','/downloads/Arnite.apk')
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', {cancelable:true})
    event.prompt = async () => ({outcome:'accepted'})
    dispatchEvent(event)
  })
  await page.getByRole('button',{name:'Install web app'}).click()
  await expect(page.getByRole('status')).toHaveText('Installation requested.')
})
