import { expect, test } from '@playwright/test'
import { PUBLISHED_BOOKS, SOCIAL_LINKS } from '../../src/config/site.js'

test('book and social links sit directly after the name on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Arnav Agarwal', level: 1 })).toBeVisible()

  const linksUnderName = page.locator('h1 + div')
  const books = linksUnderName.getByRole('region', { name: 'Books on Google Play' })
  const socials = linksUnderName.getByRole('region', { name: 'Find me online' })

  await expect(books.getByRole('link')).toHaveCount(10)
  await expect(socials.getByRole('link')).toHaveCount(5)
  for (const { title, url } of PUBLISHED_BOOKS) {
    const link = books.getByRole('link', { name: title, exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', url)
  }
  for (const { name, href } of SOCIAL_LINKS) {
    await expect(socials.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
  }
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)
  expect(noOverflow).toBe(true)
})
