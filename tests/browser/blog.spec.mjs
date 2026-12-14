import { expect, test } from '@playwright/test'

const post = {
  id: '58309e3f-58ea-49b0-9df5-cc7ff75c6211',
  title: 'Studio Notes',
  summary: 'A test article',
  body_html: '<h2>First note</h2><p>This is the preview.</p>',
  cover_url: null,
  cover_alt: '',
  published: true,
  like_count: 0,
}

test('read a published post, and keep the editor behind sign-in', async ({ page }) => {
  await page.route('https://arnite-test.example/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/arnite_posts')) {
      expect(url.searchParams.get('published')).toBe('eq.true')
      return route.fulfill({ json: url.searchParams.has('id') ? post : [post] })
    }
    if (url.pathname.endsWith('/arnite_comments')) {
      return route.fulfill({ json: [{ id: 1, author_name: 'Arnav', body: 'A public comment' }] })
    }
    return route.abort()
  })
  await page.goto('/blog')
  await page.getByRole('link', { name: post.title }).click()
  await expect(page.getByRole('heading', { name: 'First note' })).toBeVisible()
  await expect(page.getByText('A public comment')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sign in to like or comment' })).toBeVisible()
  await page.goto('/editor')
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
})

test('an admin can write and publish from the visual editor', async ({ page }) => {
  let written
  const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'admin@example.com', aud: 'authenticated' }
  await page.route('https://arnite-test.example/**', (route) => {
    const request = route.request()
    if (request.url().includes('/token')) {
      return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    }
    if (request.url().includes('/arnite_profiles')) {
      return route.fulfill({ json: { role: 'admin', display_name: 'Test admin' } })
    }
    if (request.url().includes('/arnite_posts')) {
      if (request.method() === 'GET') return route.fulfill({ json: [] })
      written = request.postDataJSON()
      return route.fulfill({ json: { ...post, ...written } })
    }
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await page.goto('/editor')
  await page.getByLabel('Title', { exact: true }).fill('Our first post')
  await page.getByLabel('Short description').fill('A short description')
  await page.getByRole('button', { name: 'Bold', exact: true }).click()
  const body = page.getByRole('textbox', { name: 'Article body' })
  await body.pressSequentially('A bold line')
  await body.press('Control+a')
  page.once('dialog', (dialog) => dialog.accept('https://example.com/source'))
  await page.getByRole('button', { name: 'Add or edit link' }).click()
  await expect(body.getByRole('link', { name: 'A bold line' })).toHaveAttribute('href', 'https://example.com/source')
  await page.getByRole('button', { name: 'Article preview' }).click()
  const preview = page.getByRole('article', { name: 'Unpublished article preview' })
  await expect(preview.getByRole('heading', { name: 'Our first post' })).toBeVisible()
  await expect(preview.locator('strong')).toHaveText('A bold line')
  await expect(preview.getByRole('link', { name: 'A bold line' })).toHaveAttribute('href', 'https://example.com/source')
  await page.getByLabel('Publish on the blog').check()
  await page.getByRole('button', { name: 'Publish changes' }).click()
  await expect(page.getByText('Post published.')).toBeVisible()
  expect(written.body_html).toContain('<strong>')
  expect(written.body_html).toContain('https://example.com/source')
  expect(written.published).toBe(true)
})
