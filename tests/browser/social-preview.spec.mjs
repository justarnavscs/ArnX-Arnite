import { expect, test } from '@playwright/test'

test('the homepage offers a small same-origin card without loading it into the UI', async ({ page, request }) => {
  const card = 'https://www.arnite.me/arnite-share-v1.jpg'
  const homepage = await request.get('/')
  expect(homepage.ok()).toBe(true)
  const html = await homepage.text()
  expect(html).toContain('property="og:image" content="' + card + '"')
  expect(html).toContain('property="og:image:width" content="1200"')
  expect(html).toContain('property="og:image:height" content="630"')
  expect(html).toContain('property="og:image:alt" content="Arnav Agarwal')
  expect(html).toContain('name="twitter:image" content="' + card + '"')
  const preview = await request.get('/arnite-share-v1.jpg')
  expect(preview.ok()).toBe(true)
  expect(preview.headers()['content-type']).toContain('image/jpeg')
  expect((await preview.body()).length).toBeLessThan(100_000)
  await page.goto('/')
  expect(await page.locator('img[src*="arnite-share-v1.jpg"]').count()).toBe(0)
})
