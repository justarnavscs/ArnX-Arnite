import { expect, test } from '@playwright/test'

test('portfolio identifies the active section and supports keyboard navigation on phones', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const toggle = page.getByRole('button', { name: 'Open navigation' })
  await toggle.click()
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Projects', exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#projects')
  await toggle.click()
  await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'location')
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('blog searches only loaded published posts and clears an empty filter', async ({ page }) => {
  await page.route('https://arnite-test.example/**', (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/arnite_posts')) {
      return route.fulfill({ json: [
        { id: 'one', title: 'Studio Notes', summary: 'Design system', created_at: '2026-12-12', published: true },
        { id: 'two', title: 'Retail update', summary: 'Accounting workflows', created_at: '2026-12-11', published: true },
      ] })
    }
    return route.abort()
  })
  await page.goto('/blog')
  const search = page.getByRole('searchbox', { name: 'Search published posts' })
  await search.fill('design')
  await expect(page.getByRole('link', { name: 'Studio Notes' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Retail update' })).toHaveCount(0)
  await search.fill('not present')
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(page.getByRole('link', { name: 'Retail update' })).toBeVisible()
})
