import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { articleHandler } from '../../api/articles.mjs'

const worker = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8')
const detail = '/blog/58309e3f-58ea-49b0-9df5-cc7ff75c6211'

test('a real service worker keeps only a public reading copy and respects a later unpublish', async ({ page, context }) => {
  let status = 'published'
  const article = articleHandler({
    env: { VITE_SUPABASE_URL: 'https://fixture.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture' },
    request: async () => status === 'outage' ? new Response('', { status: 503 }) : Response.json(status === 'published'
      ? [{ id: detail.split('/').pop(), title: 'Public reading fixture', summary: 'Public excerpt.', published: true, body_html: '<p>Editorial content.</p>' }]
      : []),
    shell: async () => '<!doctype html><html><head><title>Blog</title></head><body><div id="root"></div></body></html>',
  })
  const server = createServer((req, res) => {
    if (req.url === '/sw.js') {
      res.setHeader('Content-Type', 'application/javascript')
      res.end(worker)
    } else if (req.url === detail) {
      res.status = (code) => { res.statusCode = code; return res }
      res.send = (html) => res.end(html)
      void article(req, res)
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<!doctype html><h1>Worker fixture</h1><script>navigator.serviceWorker.register("/sw.js")</script>')
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const root = 'http://127.0.0.1:' + server.address().port
    await page.goto(root)
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    await page.goto(root + detail)
    await expect(page.getByRole('heading', { name: 'Public reading fixture' })).toBeVisible()
    await expect.poll(() => page.evaluate(async (url) => Boolean(await caches.match(url)), root + detail)).toBe(true)

    status = 'outage'
    await page.reload()
    await expect(page.getByRole('status')).toContainText('recent read-only copy')
    await expect(page.getByText('Editorial content.')).toBeVisible()
    await expect(page.locator('script, form')).toHaveCount(0)

    await context.setOffline(true)
    await page.reload()
    await expect(page.getByRole('status')).toContainText('recent read-only copy')
    await context.setOffline(false)

    status = 'unpublished'
    const gone = await page.reload()
    expect(gone.status()).toBe(404)
    await expect(page.getByRole('heading', { name: 'Article unavailable' })).toBeVisible()
    await expect.poll(() => page.evaluate(async (url) => Boolean(await caches.match(url)), root + detail)).toBe(false)

    status = 'outage'
    const unavailable = await page.reload()
    expect(unavailable.status()).toBe(503)
    await expect(page.getByRole('heading', { name: 'Public reading fixture' })).toHaveCount(0)
  } finally {
    await context.setOffline(false)
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})
