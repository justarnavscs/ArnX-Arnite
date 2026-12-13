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

test('selected work features one GitHub repository and keeps the robotics notes', async ({ page }) => {
  const destination = 'https://github.com/justarnavscs/ShopX-TRP#choose-your-edition'
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#projects')

  const work = page.locator('#projects')
  const featured = work.getByRole('article', { name: 'ShopX TRP' })
  const repo = featured.getByRole('link', { name: 'View ShopX TRP on GitHub' })
  await expect(repo).toHaveAttribute('href', destination)
  await expect(work.locator('a[href^="https://github.com/"]')).toHaveCount(1)
  await expect(work.getByRole('link', { name: 'Read the JARVIS project notes' })).toHaveAttribute('href', '/projects/jarvis.html')

  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect(repo).toBeVisible()
    const card = await featured.boundingBox()
    const link = await repo.boundingBox()
    expect(link.height).toBeGreaterThanOrEqual(44)
    expect(link.x + link.width).toBeLessThanOrEqual(card.x + card.width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
  }

  await page.route('https://github.com/**', route => route.fulfill({ body: 'Public GitHub repository' }))
  await Promise.all([page.waitForURL(destination), repo.click()])
})
