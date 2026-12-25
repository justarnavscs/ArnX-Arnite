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
      const fields = url.searchParams.get('select').split(',').map(field => field.trim())
      if (url.searchParams.has('id')) {
        expect(fields).toContain('body_html')
        expect(fields).toContain('like_count')
        return route.fulfill({ json: post })
      }
      expect(fields).toEqual(['id', 'title', 'summary', 'cover_url', 'cover_alt', 'published', 'created_at'])
      expect(url.searchParams.get('limit')).toBe('100')
      expect(route.request().headers().authorization).toBeUndefined()
      const { body_html: _body, like_count: _likes, ...card } = post
      return route.fulfill({ json: [card, { ...card, id:'80714426-907a-4e58-a53f-e3f56a3b4de7', title:'Private draft fixture', published:false }] })
    }
    if (url.pathname.endsWith('/arnite_comments')) {
      return route.fulfill({ json: [{ id: 1, author_name: literalAuthor, body: literalComment }] })
    }
    return route.abort()
  })
  await page.goto('/blog')
  await expect(page.getByRole('link', { name: post.title })).toBeVisible()
  await expect(page.getByText('Private draft fixture')).toHaveCount(0)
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


test('public index does not reload when signed-in profile verification finishes', async ({ page }) => {
  const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'admin@example.com', aud: 'authenticated' }
  let holdProfile = false
  let releaseProfile
  let indexReads = 0
  const profileGate = new Promise(resolve => { releaseProfile = resolve })
  await page.route('https://arnite-test.example/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles')) {
      if (holdProfile) await profileGate
      return route.fulfill({ json: { role: 'admin', display_name: 'Test admin' } })
    }
    if (url.pathname.endsWith('/arnite_posts')) {
      indexReads++
      expect(request.headers().authorization).toBeUndefined()
      expect(url.searchParams.get('select')).not.toContain('body_html')
      return route.fulfill({ json: [post] })
    }
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  holdProfile = true
  let before
  try {
    await page.goto('/blog')
    await expect(page.getByRole('link', { name: post.title })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open blog editor' })).toHaveCount(0)
    before = indexReads
    expect(before).toBeGreaterThan(0)
  } finally {
    releaseProfile()
  }
  await expect(page.getByRole('link', { name: 'Open blog editor' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(indexReads).toBe(before)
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

test('blog search filters loaded articles without sending the query', async ({ page }) => {
  const requests = []
  await page.route('https://arnite-test.example/**', route => {
    const url = new URL(route.request().url())
    if (!url.pathname.endsWith('/arnite_posts')) return route.abort()
    requests.push(url.toString())
    return route.fulfill({ json: [post, { ...post, id: 'ea76fc3d-1859-46c5-a498-c49b317c953f', title: 'Inventory', summary: 'Quick stock guide' }] })
  })
  await page.goto('/blog')
  const search = page.getByLabel('Search titles and descriptions')
  await expect(search).toBeHidden()
  await page.getByText('Find an article', { exact: true }).click()
  const bootstrapRequests = [...requests]
  expect(bootstrapRequests.length).toBeGreaterThan(0)
  await search.fill('QUICK inventory')
  await expect(page.getByRole('status').filter({ hasText: '1 matching article' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Inventory', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Studio Notes', exact: true })).toHaveCount(0)
  await search.fill('does not exist')
  await expect(page.getByRole('status').filter({ hasText: 'No matching articles.' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(search).toBeFocused()
  await expect(page.getByRole('link', { name: 'Studio Notes', exact: true })).toBeVisible()
  expect(requests).toEqual(bootstrapRequests)
})

test('like feedback waits for the real save and reconciles with the article count', async ({ page }) => {
  let liked = false
  let allowSave
  const saving = new Promise(resolve => { allowSave = resolve })
  const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'reader@example.com', aud: 'authenticated' }
  await page.route('https://arnite-test.example/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.endsWith('/token')) return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { role: 'commenter', display_name: 'Reader' } })
    if (path.endsWith('/arnite_posts')) return route.fulfill({ json: { ...post, like_count: Number(liked) } })
    if (path.endsWith('/arnite_comments')) return route.fulfill({ json: [] })
    if (path.endsWith('/arnite_likes')) {
      if (request.method() === 'POST') {
        await saving
        liked = true
        return route.fulfill({ status: 201, body: '' })
      }
      return route.fulfill({ json: liked ? { post_id: post.id } : null })
    }
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  await page.goto('/blog/' + post.id)
  const reaction = page.getByRole('button', { name: /^Like article,/ })
  try {
    await reaction.click()
    await expect(reaction).toBeDisabled()
    await expect(reaction).toHaveAttribute('aria-busy', 'true')
    await expect(reaction).toHaveAttribute('aria-pressed', 'false')
  } finally {
    allowSave()
  }
  await expect(reaction).toHaveAttribute('aria-pressed', 'true')
  await expect(reaction).toHaveAccessibleName('Like article, 1 like')
})


test.describe('tactile reactions and respectful comments on mobile', () => {
  test.use({ viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true })
  test('double-tap adds once, acknowledges actual save, and a rejected comment remains editable', async ({ page }) => {
    let liked = false
    let writes = 0
    let comments = []
    let allowSave
    const saving = new Promise(resolve => { allowSave = resolve })
    const user = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'reader@example.com', aud: 'authenticated' }
    await page.route('https://example.com/cover.png', route => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#785f3d"/></svg>'
    }))
    await page.route('https://arnite-test.example/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/token')) return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
      if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
      if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { role: 'commenter', display_name: 'Reader' } })
      if (path.endsWith('/arnite_posts')) return route.fulfill({ json: { ...post, like_count: Number(liked) } })
      if (path.endsWith('/arnite_comments')) {
        if (request.method() === 'POST') {
          const body = request.postDataJSON().body
          if (body === 'fuck') return route.fulfill({ status: 422, json: { code: 'PT422', message: 'Please remove offensive language.' } })
          comments = [{ id: 1, author_name: 'Reader', body }]
          return route.fulfill({ status: 201, body: '' })
        }
        return route.fulfill({ json: comments })
      }
      if (path.endsWith('/arnite_likes')) {
        if (request.method() === 'POST') {
          writes++
          await saving
          liked = true
          return route.fulfill({ status: 201, body: '' })
        }
        if (request.method() === 'DELETE') {
          writes++
          liked = false
          return route.fulfill({ status: 204, body: '' })
        }
        return route.fulfill({ json: liked ? { post_id: post.id } : null })
      }
      return route.abort()
    })
    await page.goto('/signin')
    await page.getByLabel('Email', { exact: true }).fill(user.email)
    await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
    await page.getByRole('button', { name: 'Log in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
    await page.goto('/blog/' + post.id)
    const reaction = page.getByRole('button', { name: /^Like article,/ })
    const surface = page.locator('.blog-like-surface')
    await expect(surface).toBeVisible()
    await surface.scrollIntoViewIfNeeded()
    const box = await surface.boundingBox()
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    try {
      await page.touchscreen.tap(x, y)
      expect(writes).toBe(0)
      await page.waitForTimeout(400)
      await page.touchscreen.tap(x, y)
      await page.touchscreen.tap(x, y)
      await expect(reaction).toHaveAttribute('aria-busy', 'true')
      await expect(reaction).toHaveAttribute('aria-pressed', 'false')
      expect(writes).toBe(1)
      await expect(page.locator('.blog-heart-confirmation')).toHaveCount(0)
      await page.touchscreen.tap(x, y)
      await page.touchscreen.tap(x, y)
      expect(writes).toBe(1)
    } finally {
      allowSave()
    }
    await expect(reaction).toHaveAttribute('aria-pressed', 'true')
    await expect(reaction).toHaveAccessibleName('Like article, 1 like')
    await expect(page.locator('.blog-heart-confirmation')).toHaveCount(1)
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    expect(writes).toBe(1)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.blog-heart-confirmation')).toBeHidden()
    await reaction.focus()
    await reaction.press('Enter')
    await expect(reaction).toHaveAttribute('aria-pressed', 'false')
    expect(writes).toBe(2)

    const comment = page.getByLabel('Write a comment')
    await comment.fill('fuck')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByText('Please remove offensive language and try again. Your comment is still here.')).toBeVisible()
    await expect(comment).toHaveValue('fuck')
    await comment.fill('Great article!')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByText('Great article!', { exact: true })).toBeVisible()
    await expect(comment).toHaveValue('')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
