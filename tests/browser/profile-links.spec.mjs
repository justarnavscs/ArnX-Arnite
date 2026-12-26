import { expect, test } from '@playwright/test'
import { PUBLISHED_BOOKS, SOCIAL_LINKS } from '../../src/config/site.js'

test('social links stay near the name; Books opens a separate complete collection on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Arnav Agarwal', level: 1 })).toBeVisible()
  await expect(page.locator('.startup-intro:modal')).toHaveCount(0)
  const socials = page.locator('h1 + div').getByRole('region', { name: 'Find me online' })
  await expect(socials.getByRole('link')).toHaveCount(5)
  for (const { name, href } of SOCIAL_LINKS) {
    await expect(socials.getByRole('link', { name, exact: true })).toHaveAttribute('href', href)
  }
  const studioInstagram = 'https://www.instagram.com/thestudioarnx/'
  await expect(socials.getByRole('link', { name: 'Instagram — The Studio ArnX', exact: true })).toHaveAttribute('href', studioInstagram)
  await expect(page.locator(`a[href="${studioInstagram}"]`)).toHaveCount(3)
  await expect(page.locator('a[href*="instagram.com/studio.arnet"]')).toHaveCount(0)
  await expect(page.locator('a[href="https://www.instagram.com/just_arnav_19/"]')).toHaveCount(3)
  await expect(page.locator('#books')).toHaveCount(0)
  await expect(page.locator('a[href^="https://play.google.com/store/books/details/"]')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
  await page.getByRole('button',{name:'Open navigation'}).click()
  const booksLink=page.locator('.phone-nav').getByRole('link',{name:'Books',exact:true})
  await expect(booksLink).toHaveAttribute('href','/books.html')
  await booksLink.click()
  await expect(page).toHaveURL(/\/books\.html$/)
  await expect(page.locator('.book-card')).toHaveCount(11)
  await expect(page.locator('.book-card a.retailer[href="https://play.google.com/store/audiobooks/details/Arnav_Agarwal_The_Only_Protocol?id=AQAAAEBaXgceTM"]')).toHaveCount(1)
  for (const { url } of PUBLISHED_BOOKS) {
    await expect(page.locator('.book-card a.retailer[href="'+url+'"]')).toHaveCount(1)
  }
})

test('selected work opens the Solo app and links to both editions on GitHub', async ({ page }) => {
  const soloUrl = 'https://shopx-trp.vercel.app/'
  const githubUrl = 'https://github.com/justarnavscs/ShopX-TRP#choose-your-edition'
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/#projects')

  const work = page.locator('#projects')
  const featured = work.getByRole('article', { name: 'ShopX TRP' })
  const solo = featured.getByRole('link', { name: 'Open Solo web app' })
  const repo = featured.getByRole('link', { name: 'View ShopX TRP on GitHub' })
  await expect(solo).toHaveAttribute('href', soloUrl)
  await expect(repo).toHaveAttribute('href', githubUrl)
  await expect(featured.getByText(/Team is self-hosted/)).toBeVisible()
  await expect(work.locator('a[href^="https://github.com/"]')).toHaveCount(1)
  await expect(work.getByRole('link', { name: 'Read the JARVIS project notes' })).toHaveCount(0)

  await page.setViewportSize({ width: 768, height: 844 })
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await page.getByRole('navigation').getByRole('link', { name: 'Projects', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveAttribute('aria-expanded', 'false')

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    const card = await featured.boundingBox()
    for (const action of [solo, repo]) {
      await expect(action).toBeVisible()
      const link = await action.boundingBox()
      expect(link.height).toBeGreaterThanOrEqual(44)
      expect(link.x).toBeGreaterThanOrEqual(card.x)
      expect(link.x + link.width).toBeLessThanOrEqual(card.x + card.width)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
  }

  await page.route(soloUrl, route => route.fulfill({ body: 'ShopX TRP Solo' }))
  await Promise.all([page.waitForURL(soloUrl), solo.click()])
  await page.goto('/#projects')
  await page.route('https://github.com/**', route => route.fulfill({ body: 'Public GitHub repository' }))
  await Promise.all([page.waitForURL(githubUrl), repo.click()])
})
