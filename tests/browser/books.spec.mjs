import { expect, test } from '@playwright/test'
import { sitemapDocument } from '../../api/sitemap.mjs'
import { bookPaths } from '../../src/lib/book-paths.mjs'

test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 700 } })

test('every book is discoverable and has an accurate indexable detail page without JavaScript', async ({ page }) => {
  const origin = 'https://www.arnite.me'
  await page.goto('/books.html')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Books by Arnav Agarwal')
  const catalog = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())
  const items = catalog.mainEntity.itemListElement.map(x => x.item)
  expect(items).toHaveLength(11)
  expect(items.map(x => new URL(x.url).pathname)).toEqual(bookPaths)
  expect(new Set(items.map(x => x.sameAs)).size).toEqual(11)
  const xml = sitemapDocument([])
  for (const [i, item] of items.entries()) {
    const path = bookPaths[i]
    expect(xml.split('<loc>' + origin + path + '</loc>').length).toEqual(2)
    const link = page.getByRole('link', { name: item.name, exact: true })
    await expect(link).toHaveAttribute('href', path)
    const isAudio = item['@type'] === 'Audiobook'
    await expect(page.getByRole('link', { name: (isAudio ? 'Listen on Google Play — ' : 'Google Play Books — ') + item.name })).toHaveAttribute('href', item.sameAs)
    await link.click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(item.name)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', item.url)
    await expect(page.getByRole('link', { name: isAudio ? 'Listen on Google Play' : 'View on Google Play Books' })).toHaveAttribute('href', item.sameAs)
    const structured = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())
    expect(structured['@graph'][0]).toEqual(item)
    await expect(page.getByText(item.description, { exact: true })).toBeVisible()
    if (isAudio) {
      expect(item.duration).toEqual('PT1H15M')
      expect(item.abridged).toBe(false)
      expect(item.numberOfPages).toBeUndefined()
      expect(item.datePublished).toBeUndefined()
      await expect(page.getByText('AI-narrated by Madison (from Google)',{exact:true})).toBeVisible()
      await expect(page.getByRole('link',{name:'Explore the ebook edition'})).toHaveAttribute('href','/b/107')
      await expect(page.locator('audio, video, iframe')).toHaveCount(0)
    }
    const width = await page.locator('body').evaluate(body => ({ scroll: body.scrollWidth, viewport: document.documentElement.clientWidth }))
    expect(width.scroll).toBeLessThanOrEqual(width.viewport)
    await page.getByRole('link', { name: 'All books' }).click()
  }
  expect(xml).not.toMatch(/play\.google\.com|\/account|\/admin|\/signin/u)
})
