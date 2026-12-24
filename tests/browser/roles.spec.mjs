import { expect, test } from '@playwright/test'

const user = { id: '10000000-0000-4000-8000-000000000001', email: 'staff@example.test', aud: 'authenticated' }
const memberId = '10000000-0000-4000-8000-000000000002'
const postId = '10000000-0000-4000-8000-000000000003'
const commentId = '10000000-0000-4000-8000-000000000004'
const post = { id: postId, title: 'Fixture article', summary: 'Summary', cover_url: null,
  body_html: '<p>Body</p>', created_at: '2026-12-16T00:00:00.000Z', like_count: 0, published: true }

async function login(page, role, rest) {
  await page.route('**/api/push?view=health', route => route.fulfill({ json: { enabled: false } }))
  await page.route('**/api/newsletter', route => route.fulfill({ json: { available: false } }))
  await page.route('https://arnite-test.example/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: {
      user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600,
    } })
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: [{ policy_version: '2026-12-14' }] })
    if (url.pathname.endsWith('/arnite_profiles') && url.searchParams.has('id')) {
      return route.fulfill({ json: { role, display_name: 'Fixture staff' } })
    }
    if (url.pathname.endsWith('/rpc/arnite_owner_notification_activity')) {
      expect(role).toBe('owner')
      return route.fulfill({ json: [] })
    }
    if (url.pathname.endsWith('/arnite_likes')) return route.fulfill({ json: [] })
    return rest(route, url)
  })
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
}

test('writer enters My drafts on mobile, with no controls or payload to publish or set an image', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let saved
  await login(page, 'writer', (route, url) => {
    if (!url.pathname.endsWith('/arnite_posts')) return route.abort()
    if (route.request().method() === 'POST') {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: { ...post, ...saved, published: false } })
    }
    expect(url.searchParams.get('published')).toBe('eq.false')
    expect(url.searchParams.get('select')).not.toContain('draft_writer_id')
    return route.fulfill({ json: [] })
  })
  await expect(page.getByRole('definition').filter({ hasText: /^Writer.*unpublished drafts/ })).toBeVisible()
  await page.getByRole('link', { name: 'Open my drafts' }).click()
  await expect(page.getByRole('heading', { name: 'My drafts' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Admin panel' })).toHaveCount(0)
  await expect(page.getByLabel('Publish on the blog')).toHaveCount(0)
  await expect(page.getByLabel('Cover image URL')).toHaveCount(0)
  await page.getByLabel('Title', { exact: true }).fill('An original draft')
  await page.getByLabel('Short description').fill('Draft summary')
  await page.getByRole('textbox', { name: 'Article body' }).fill('Private first draft.')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect(page.getByText('Draft saved.')).toBeVisible()
  expect(saved).toEqual({ title: 'An original draft', summary: 'Draft summary', body_html: '<p>Private first draft.</p>' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
})

test('moderator removes a confirmed public comment but cannot enter either editor or admin', async ({ page }) => {
  let deleted = false
  await login(page, 'moderator', (route, url) => {
    if (url.pathname.endsWith('/arnite_posts')) return route.fulfill({ json: url.searchParams.has('id') ? post : [post] })
    if (url.pathname.endsWith('/arnite_comments')) {
      if (route.request().method() === 'DELETE') {
        expect(url.searchParams.get('id')).toBe(`eq.${commentId}`)
        expect(url.searchParams.get('post_id')).toBe(`eq.${postId}`)
        deleted = true
        return route.fulfill({ json: { id: commentId } })
      }
      return route.fulfill({ json: deleted ? [] : [{ id: commentId, author_name: 'Reader', body: 'Fixture comment' }] })
    }
    return route.abort()
  })
  await page.getByRole('link', { name: 'Find comments to moderate' }).click()
  await page.getByRole('link', { name: post.title }).click()
  await expect(page.getByText('Fixture comment')).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Remove comment' }).click()
  await expect(page.getByText('Fixture comment')).toHaveCount(0)
  expect(deleted).toBe(true)
  for (const path of ['/editor','/site-editor','/admin']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
  }
})

for (const role of ['owner', 'admin']) {
  test(`${role} sees the directory; only owner can confirm a Writer assignment`, async ({ page }) => {
    let assigned = 'commenter'
    const changes = []
    await login(page, role, (route, url) => {
      if (url.pathname.endsWith('/arnite_profiles')) return route.fulfill({ json: [
        { ...user, role, display_name: 'Fixture staff', created_at: post.created_at },
        { id: memberId, email: 'member@example.test', role: assigned, display_name: 'Fixture member', created_at: post.created_at },
      ] })
      if (url.pathname.endsWith('/rpc/arnite_set_role')) {
        const change = route.request().postDataJSON()
        if (change.new_role === 'writer') expect(role).toBe('owner')
        changes.push(change)
        assigned = change.new_role
        return route.fulfill({ json: null })
      }
      return route.abort()
    })
    await page.getByRole('link', { name: 'Open admin panel without holding', exact: true }).click()
    await expect(page.getByText('Fixture member')).toBeVisible()
    const overview = page.getByRole('region', { name: 'Admin overview' })
    await expect(overview.getByRole('status')).toHaveText('Latest loaded directory')
    await expect(overview.getByRole('heading', { name: 'Recent profiles' })).toBeVisible()
    await expect(overview.getByLabel('Staff share of loaded profiles')).toHaveText('50%')
    await expect(overview.getByText('1 of 2 loaded profiles with staff roles')).toBeVisible()
    await page.setViewportSize({ width: 320, height: 760 })
    await expect(overview).toBeVisible()
    expect(await overview.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByText('What each role can do').click()
    await expect(page.getByText(/Creates and edits own unpublished drafts/)).toBeVisible()
    await expect(page.getByLabel('Role for Fixture staff')).toHaveCount(0)
    const select = page.getByLabel('Role for Fixture member')
    if (role === 'admin') {
      await expect(select).toBeVisible()
      await expect(select.locator('option[value="writer"]')).toHaveCount(0)
      page.once('dialog', dialog => dialog.accept())
      await select.selectOption('viewer')
      await expect(select).toHaveValue('viewer')
      expect(changes).toEqual([{ target: memberId, new_role: 'viewer' }])
      return
    }
    page.once('dialog', dialog => dialog.dismiss())
    await select.selectOption('writer')
    await expect(select).toHaveValue('commenter')
    expect(changes).toHaveLength(0)
    page.once('dialog', dialog => dialog.accept())
    await select.selectOption('writer')
    await expect(page.getByText('Role updated to Writer.')).toBeVisible()
    await expect(select).toHaveValue('writer')
    await expect(overview.getByLabel('Staff share of loaded profiles')).toHaveText('100%')
    expect(changes).toEqual([{ target: memberId, new_role: 'writer' }])
  })
}


test('admin overview does not invent counts if the directory cannot load', async ({ page }) => {
  await login(page, 'admin', (route, url) => {
    if (url.pathname.endsWith('/arnite_profiles')) return route.fulfill({ status: 503, json: { message: 'Unavailable' } })
    return route.abort()
  })
  await page.getByRole('link', { name: 'Open admin panel without holding', exact: true }).click()
  const overview = page.getByRole('region', { name: 'Admin overview' })
  // Supabase retries temporary 503 responses. During the retry window, counts must remain unknown.
  await expect(overview.getByLabel('Staff share of loaded profiles')).toHaveText('—')
  await expect(overview.getByRole('status')).toHaveText('Directory unavailable', { timeout: 20_000 })
  await expect(overview.getByLabel('Staff share of loaded profiles')).toHaveText('—')
  await expect(page.getByText('Couldn’t load users. Refresh to try again.')).toBeVisible()
})


test('signed-in account settings link to real features and only request recovery after confirmation', async ({ page }) => {
  const requests = []
  await login(page, 'viewer', (route, url) => {
    if (url.pathname.endsWith('/recover')) {
      requests.push(route.request().postDataJSON())
      return route.fulfill({ json: {} })
    }
    return route.abort()
  })
  await page.setViewportSize({ width: 320, height: 760 })
  const security = page.getByRole('region', { name: 'Sign-in and security' })
  await expect(security.getByRole('link', { name: 'Security activity' })).toHaveAttribute('href', '/account-activity')
  await expect(page.getByRole('region', { name: 'Notifications and email' }).getByRole('link', { name: 'Email preferences' })).toHaveAttribute('href', '/notifications')
  await expect(page.getByRole('region', { name: 'On this device' }).getByRole('link', { name: 'Install Arnite' })).toHaveAttribute('href', '/install')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await security.getByRole('link', { name: 'Reset password' }).click()
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible()
  const email = page.getByLabel('Email', { exact: true })
  await expect(email).toHaveValue(user.email)
  await expect(email).toHaveAttribute('readonly', '')
  expect(requests).toHaveLength(0)
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByText(/If an account exists for that address/)).toBeVisible()
  expect(requests).toHaveLength(1)
  expect(requests[0].email).toBe(user.email)
  await page.getByRole('link', { name: 'Back to your account' }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
})

test('network panel is creator only and disabled server never shows change controls', async ({page})=>{
  let calls=0
  await page.route('**/api/network-ip',route=>{
    calls++
    expect(route.request().postDataJSON()).toEqual({action:'list'})
    return route.fulfill({status:503,json:{error:'Network control is not connected.'}})
  })
  await login(page,'owner',(route,url)=>url.pathname.endsWith('/arnite_profiles')?route.fulfill({json:[{...user,role:'owner',display_name:'Creator',created_at:post.created_at}]}):route.abort())
  await page.goto('/admin')
  const panel=page.getByRole('region',{name:'Network blocks'})
  await expect(panel).toBeVisible()
  await page.setViewportSize({width:320,height:760})
  await panel.getByRole('button',{name:'Check network connection'}).click()
  await expect(panel.getByRole('status')).toHaveText('Network control is not connected.')
  await expect(panel.getByRole('button',{name:'Observe',exact:true})).toHaveCount(0)
  expect(calls).toBe(1)
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
})
test('mock network panel only sends an explicit confirmed exact-IP action', async ({page})=>{
  const requests=[]
  await page.route('**/api/network-ip',route=>{
    const data=route.request().postDataJSON();requests.push(data)
    return route.fulfill({json:{version: data.action==='change'?5:4,rules:data.action==='change'?[{id:'ip_test',ip:'192.0.2.11',action:'log'}]:[]}})
  })
  await login(page,'owner',(route,url)=>url.pathname.endsWith('/arnite_profiles')?route.fulfill({json:[{...user,role:'owner',display_name:'Creator',created_at:post.created_at}]}):route.abort())
  await page.goto('/admin')
  const panel=page.getByRole('region',{name:'Network blocks'})
  await panel.getByRole('button',{name:'Check network connection'}).click()
  await panel.getByRole('textbox',{name:'Single IP address'}).fill('192.0.2.11')
  await panel.getByRole('button',{name:'Observe',exact:true}).click()
  expect(requests).toHaveLength(1)
  await panel.getByRole('button',{name:'Cancel'}).click()
  expect(requests).toHaveLength(1)
  await panel.getByRole('button',{name:'Observe',exact:true}).click()
  await panel.getByRole('button',{name:'Confirm change'}).click()
  await expect(panel.getByRole('status')).toHaveText('Firewall change verified.')
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual({action:'change',operation:'observe',version:4,ip:'192.0.2.11',requestId:expect.any(String)})
})
