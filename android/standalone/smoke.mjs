// Tests the React bundle at its Android origin, not hardware or the WebView wrapper.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'

const root = resolve(process.argv[2] ?? 'dist')
const app = 'https://tauri.localhost'
const browser = await chromium.launch({ executablePath: process.env.ARNITE_CHROMIUM_PATH || undefined })
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, reducedMotion: 'no-preference' })
  const blocked = []
  await ctx.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== app) {
      blocked.push(url.hostname)
      return route.abort()
    }
    const path = url.pathname
    if (path === '/public-profile.json' && !existsSync(resolve(root, 'public-profile.json'))) return route.fulfill({ json: {} })
    const file = ['/', '/settings', '/install', '/blog', '/account'].includes(path) ? 'index.html' :
      ['/privacy', '/terms'].includes(path) ? path.slice(1) + '.html' : path.slice(1)
    await route.fulfill({ path: resolve(root, file) })
  })
  const page = await ctx.newPage()
  await page.goto(app)
  const coin = page.getByRole('dialog', { name: 'The Studio ArnX brand introduction' })
  await coin.waitFor()
  assert.equal(await coin.locator('img[src="/logo.png"]').first().evaluate(img => img.complete && img.naturalWidth > 0), true)
  await coin.getByRole('button', { name: 'Skip' }).click()
  await page.getByRole('heading', { level: 1 }).first().waitFor()
  assert.match(await page.getByRole('heading', { level: 1 }).first().innerText(), /Arnav\s+Agarwal/i)
  const tabs = page.getByRole('navigation', { name: 'Arnite app' })
  await tabs.getByRole('link', { name: 'Blog' }).click()
  await page.getByRole('heading', { name: 'Couldn’t connect' }).waitFor()
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.getByRole('heading', { name: 'Couldn’t connect' }).waitFor()
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); window.dispatchEvent(new Event('offline')) })
  await page.getByRole('heading', { name: 'You’re offline' }).waitFor()
  await page.getByRole('status').filter({ hasText: 'Offline · portfolio available' }).waitFor()
  await tabs.getByRole('link', { name: 'Settings' }).click()
  const option = page.getByRole('switch', { name: 'Reduce transparency' })
  await option.check()
  await page.reload()
  assert.equal(await option.isChecked(), true)
  assert.equal(await page.getByRole('switch', { name: 'Allow Google ads' }).count(), 0)
  assert.equal(await page.getByRole('link', { name: /Your account/ }).getAttribute('href'), '/account')
  await page.goto(app + '/install')
  await page.getByText('Installed on this device', { exact: true }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Check for updates' }).getAttribute('href'), 'https://www.arnite.me/install')
  await page.goto(app + '/account')
  await page.getByRole('heading', { name: 'Continue securely in your browser' }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Open Arnite' }).getAttribute('href'), 'https://www.arnite.me/account')
  assert.equal(await page.locator('input[type=password]').count(), 0)
  await page.goto(app + '/privacy')
  assert.match(await page.title(), /Privacy/i)
  assert.ok(blocked.every(host => host === 'qitdgnsojjjlbjnhmxif.supabase.co'), 'unexpected external resources')
  console.log('Bundled Android-origin smoke passed: offline cold start, app tabs, branded retry, persisted appearance, install state, secure browser handoff, privacy.')
} finally {
  await browser.close()
}
