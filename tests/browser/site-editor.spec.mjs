import { expect, test } from '@playwright/test'

const fresh = () => ({ stage: 'draft', revision: 0, content: {} })
const owner = { id: '2a777e91-8678-4251-8fff-c6ea0d753d81', email: 'site-owner@example.com', aud: 'authenticated' }

async function fixture(context, role = 'owner') {
  let draft = fresh()
  let live = { ...fresh(), stage: 'published' }
  let writes = 0
  await context.route('https://arnite-test.example/**', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: {
      user: owner, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600,
    } })
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles')) return route.fulfill({ json: { role, display_name: 'Test account' } })
    if (url.pathname.endsWith('/arnite_site_versions')) {
      if (request.method() === 'PATCH') {
        writes++
        expect(request.headers().authorization).toBe('Bearer test-access-token')
        expect(url.searchParams.get('stage')).toBe('eq.draft')
        if (url.searchParams.get('revision') !== 'eq.' + draft.revision) return route.fulfill({ json: [] })
        draft = { ...draft, content: request.postDataJSON().content, revision: draft.revision + 1 }
        return route.fulfill({ json: [draft] })
      }
      if (url.searchParams.get('stage') === 'eq.published') {
        expect(request.headers().authorization).toBeUndefined()
        return route.fulfill({ json: [{ content: live.content }] })
      }
      expect(request.headers().authorization).toBe('Bearer test-access-token')
      expect(role).toBe('owner')
      return route.fulfill({ json: [draft, live] })
    }
    if (url.pathname.endsWith('/arnite_publish_site_draft')) {
      writes++
      expect(request.headers().authorization).toBe('Bearer test-access-token')
      const expected = request.postDataJSON()
      if (expected.expected_draft !== draft.revision || expected.expected_live !== live.revision) {
        return route.fulfill({ status: 409, json: { code: 'PT409', message: 'Conflict' } })
      }
      live = { ...live, content: draft.content, revision: live.revision + 1 }
      return route.fulfill({ json: [live] })
    }
    return route.abort()
  })
  return {
    writes: () => writes,
    advanceDraft: () => { draft = { ...draft, revision: draft.revision + 1 } },
  }
}

async function signIn(page) {
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(owner.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

async function changeTitle(page, title) {
  await page.locator('#shopx-title [data-arnite-field]').click()
  const dialog = page.getByRole('dialog', { name: 'Edit homepage field' })
  await dialog.getByRole('textbox').fill(title)
  await dialog.getByRole('button', { name: 'Apply to preview' }).click()
  await expect(page.locator('#shopx-title')).toHaveText(title)
}

test('owner can preview and save privately, then explicitly publish to the actual homepage', async ({ page, context }) => {
  await fixture(context)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signIn(page)
  await page.goto('/site-editor')
  await expect(page.getByRole('heading', { name: 'Visual site editor' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Publish draft' })).toBeDisabled()
  await changeTitle(page, 'ShopX Retail')
  await expect(page.getByRole('button', { name: 'Publish draft' })).toBeDisabled()
  await page.getByRole('searchbox', { name: 'Find a field' }).fill('https://shopx-trp.vercel.app/')
  await page.getByLabel('Edit a field').selectOption('https-shopx-trp-vercel-app')
  const dialog = page.getByRole('dialog', { name: 'Edit homepage field' })
  await dialog.getByRole('textbox').fill('javascript:alert(1)')
  await dialog.getByRole('button', { name: 'Apply to preview' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter an HTTPS URL')
  await dialog.getByRole('textbox').fill('https://shopx-trp.vercel.app/?edition=solo')
  await dialog.getByRole('button', { name: 'Apply to preview' }).click()
  await page.getByRole('button', { name: 'Save private draft' }).click()
  await expect(page.getByText('Private draft saved.', { exact: false })).toBeVisible()
  const publicPage = await context.newPage()
  await publicPage.goto('/#projects')
  await expect(publicPage.locator('#shopx-title')).toHaveText('ShopX TRP')
  await expect(publicPage.getByRole('link', { name: 'Open Solo web app' })).toHaveAttribute('href', 'https://shopx-trp.vercel.app/')
  await page.reload()
  await expect(page.locator('#shopx-title')).toHaveText('ShopX Retail')
  page.once('dialog', (item) => item.accept())
  await page.getByRole('button', { name: 'Publish draft' }).click()
  await expect(page.getByText('Published. Visitors will see', { exact: false })).toBeVisible()
  await publicPage.reload()
  await expect(publicPage.locator('#shopx-title')).toHaveText('ShopX Retail')
  await expect(publicPage.getByRole('link', { name: 'Open Solo web app' })).toHaveAttribute('href', 'https://shopx-trp.vercel.app/?edition=solo')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('anonymous and admin accounts cannot open the homepage editor', async ({ page, context }) => {
  const api = await fixture(context, 'admin')
  await page.goto('/site-editor')
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await signIn(page)
  await page.goto('/site-editor')
  await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
  expect(api.writes()).toBe(0)
})

test('a newer draft prevents stale saves and stale publication without losing the current preview', async ({ page, context }) => {
  const api = await fixture(context)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signIn(page)
  await page.goto('/site-editor')
  await changeTitle(page, 'Revision one')
  await page.getByRole('button', { name: 'Save private draft' }).click()
  await expect(page.getByText('Private draft saved.', { exact: false })).toBeVisible()
  api.advanceDraft()
  page.once('dialog', (item) => item.accept())
  await page.getByRole('button', { name: 'Publish draft' }).click()
  await expect(page.getByRole('alert')).toContainText('Another tab changed this draft')
  await changeTitle(page, 'Keep this preview')
  await page.getByRole('button', { name: 'Save private draft' }).click()
  await expect(page.getByRole('alert')).toContainText('Another tab changed this draft')
  await expect(page.locator('#shopx-title')).toHaveText('Keep this preview')
})
