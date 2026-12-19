import { expect, test } from '@playwright/test'

const literalAuthor = '<em>Comment author</em>'
const literalComment = '<strong>Comment formatting</strong> & plain text'

const post = {
  id: '58309e3f-58ea-49b0-9df5-cc7ff75c6211',
  title: 'Studio Notes',
  summary: 'A test article',
  body_html: '<h2>First note</h2><p data-untrusted="sample">This is the preview.</p><mark>Unsupported article formatting</mark>' +
    '<p><a href="https://example.com/source">HTTPS source</a> <a href="/blog">Blog index</a></p>' +
    '<p><a href="http://example.com">Insecure source</a> <a href="//example.com">Unqualified URL</a>' +
    ' <a href="https://editor:token@example.com">Credentials URL</a> <a href="mailto:editor@example.com">Email URL</a></p>',
  cover_url: 'https://example.com/cover.png',
  cover_alt: 'Article cover',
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
      return route.fulfill({ json: [{ id: 1, author_name: literalAuthor, body: literalComment }] })
    }
    return route.abort()
  })
  await page.goto('/blog')
  await page.getByRole('link', { name: post.title }).click()
  await expect(page.getByRole('heading', { name: 'First note' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'HTTPS source' })).toHaveAttribute('href', 'https://example.com/source')
  await expect(page.getByRole('link', { name: 'Blog index' })).toHaveAttribute('href', '/blog')
  for (const label of ['Insecure source', 'Unqualified URL', 'Credentials URL', 'Email URL']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible()
    expect(await page.getByText(label, { exact: true }).getAttribute('href')).toBeNull()
  }
  await expect(page.getByAltText('Article cover')).toHaveAttribute('referrerpolicy', 'no-referrer')
  const article = page.locator('.arnite-article')
  await expect(article.getByText('This is the preview.')).toBeVisible()
  await expect(article.locator('[data-untrusted], mark')).toHaveCount(0)
  await expect(article.getByText('Unsupported article formatting')).toBeVisible()
  const comment = page.getByRole('article').filter({ hasText: literalComment })
  await expect(comment.getByText(literalAuthor, { exact: true })).toBeVisible()
  await expect(comment.getByText(literalComment, { exact: true })).toBeVisible()
  await expect(comment.locator('em, strong')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Sign in to like or comment' })).toBeVisible()
  await page.goto('/editor')
  await expect(page.getByRole('heading', { name: 'Log in', exact: true })).toBeVisible()
})

test('an admin can write and publish from the visual editor', async ({ page }) => {
  let written
  let releaseWrite
  const waitForWrite = new Promise((resolve) => { releaseWrite = resolve })
  const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'admin@example.com', aud: 'authenticated' }
  await page.route('https://arnite-test.example/**', async (route) => {
    const request = route.request()
    if (request.url().includes('/token')) {
      return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    }
    if (request.url().includes('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (request.url().includes('/arnite_profiles')) {
      return route.fulfill({ json: { role: 'admin', display_name: 'Test admin' } })
    }
    if (request.url().includes('/arnite_posts')) {
      if (request.method() === 'GET') return route.fulfill({ json: [] })
      written = request.postDataJSON()
      await waitForWrite
      return route.fulfill({ json: { ...post, ...written } })
    }
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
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
  try {
    await expect(page.getByRole('button', { name: 'Publishing…' })).toBeDisabled()
    await expect(page.getByLabel('Title', { exact: true })).toBeDisabled()
    await expect(page.getByText('Post published.')).toHaveCount(0)
  } finally {
    releaseWrite()
  }
  await expect(page.getByText('Post published.')).toBeVisible()
  await expect(page.getByLabel('Title', { exact: true })).toBeEnabled()
  expect(written.body_html).toContain('<strong>')
  expect(written.body_html).toContain('https://example.com/source')
  expect(written.published).toBe(true)
})
