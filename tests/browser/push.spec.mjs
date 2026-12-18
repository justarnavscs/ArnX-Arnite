import { expect, test } from '@playwright/test'

const user = { id: '58309e3f-58ea-49b0-9df5-cc7ff75c6211', email: 'browser-test@example.test', aud: 'authenticated' }
const title = 'Published fixture article'
const endpoint = 'https://fcm.googleapis.com/fcm/send/FixtureToken-123456789'

async function openFixture(page, { role = 'commenter', enabled = true, acknowledged = true, subscribed = false } = {}) {
  const actions = []
  let active = subscribed
  await page.addInitScript(({ endpoint, subscribed }) => {
    let permission = 'default'
    let subscription = null
    function makeSubscription() {
      return { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'fixture', auth: 'fixture' } }),
        unsubscribe: async () => { subscription = null; return true } }
    }
    if (subscribed) { subscription = makeSubscription(); permission = 'granted' }
    window.permissionRequests = 0
    Object.defineProperty(window, 'Notification', { configurable: true, value: {
      get permission() { return permission },
      async requestPermission() { window.permissionRequests++; permission = 'granted'; return 'granted' },
    } })
    if (!window.PushManager) window.PushManager = function PushManager() {}
    Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true, value: Promise.resolve({
      pushManager: {
        async getSubscription() { return subscription },
        async subscribe() {
          subscription = makeSubscription()
          return subscription
        },
      },
    }) })
  }, { endpoint, subscribed })
  await page.route('https://arnite-test.example/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/arnite_owner_notification_activity')) return route.fulfill({ json: [] })
    if (path.endsWith('/token')) return route.fulfill({ json: { user, access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600 } })
    if (path.endsWith('/arnite_profiles')) return route.fulfill({ json: { display_name: 'Fixture', role } })
    if (path.endsWith('/arnite_account_acknowledgments')) return route.fulfill({ json: acknowledged ? [{ policy_version: '2026-12-14' }] : [] })
    if (path.endsWith('/arnite_posts')) return route.fulfill({ json: [{ id: user.id, title, summary: 'Preview text' }] })
    return route.abort()
  })
  await page.route('**/api/push', (route) => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: { enabled, manageable: enabled, publicKey: 'AQID' } })
    expect(req.headers().authorization).toBe('Bearer test-access-token')
    const message = req.postDataJSON()
    actions.push(message)
    if (message.action === 'add') { expect(message.subscription.endpoint).toBe(endpoint); active = true }
    if (message.action === 'remove') { expect(message.endpoint).toBe(endpoint); active = false }
    if (message.action === 'broadcast') return route.fulfill({ json: { attempted: 3, accepted: 1, expired: 1, failed: 1, cleanupFailures: 0 } })
    return route.fulfill({ json: { active } })
  })
  return actions
}

async function signIn(page) {
  await page.goto('/signin')
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill('Test-password-123!')
  await page.getByRole('button', { name: 'Log in', exact: true }).click()
  await expect(page).toHaveURL(/\/account$/)
}

test('at phone width opt-in is explicit, per browser, and reversible', async ({ page }) => {
  const actions = await openFixture(page)
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto('/browser-notifications')
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
  await signIn(page)
  await page.getByRole('link', { name: 'Browser notifications', exact: true }).click()
  const enable = page.getByRole('button', { name: 'Turn on browser notifications' })
  await expect(enable).toBeEnabled()
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
  await enable.click()
  await expect(page.getByText('Browser notifications are on for this device.').first()).toBeVisible()
  expect(await page.evaluate(() => window.permissionRequests)).toBe(1)
  await page.getByRole('button', { name: 'Turn off browser notifications' }).click()
  await expect(page.getByText('Browser notifications are off for this device.')).toBeVisible()
  expect(actions.map((x) => x.action)).toEqual(['add', 'remove'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('disabled configuration and unacknowledged roles never prompt', async ({ page }) => {
  await openFixture(page, { enabled: false })
  await signIn(page)
  await page.getByRole('link', { name: 'Browser notifications', exact: true }).click()
  await expect(page.getByText('Browser notifications aren’t available to enable yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Turn on browser notifications' })).toHaveCount(0)
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
  await page.goto('/push-editor')
  await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
})

test('owner selects a published article and confirms a push; counts are not device delivery', async ({ page }) => {
  const actions = await openFixture(page, { role: 'owner' })
  await signIn(page)
  await page.goto('/push-editor')
  await page.getByLabel('Published article').selectOption(user.id)
  await expect(page.getByRole('region', { name: 'Notification preview' }).getByText(title)).toBeVisible()
  const send = page.getByRole('button', { name: 'Send browser notification' })
  page.once('dialog', (dialog) => dialog.dismiss())
  await send.click()
  expect(actions.length).toBe(0)
  page.once('dialog', (dialog) => dialog.accept())
  await send.click()
  await expect(page.getByText(/Attempted 3: 1 accepted by push services/)).toBeVisible()
  await expect(send).toBeDisabled()
  await expect(page.getByRole('timer')).toContainText('Next send in')
  expect(actions[0]).toMatchObject({ action: 'broadcast', kind: 'post', postId: user.id })
})

test('withdrawing alerts does not require agreeing to newer account policies', async ({ page }) => {
  const actions = await openFixture(page, { acknowledged: false, subscribed: true })
  await signIn(page)
  await page.goto('/browser-notifications')
  await expect(page.getByRole('link', { name: 'Review account policies to turn on alerts' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Turn on browser notifications' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Turn off browser notifications' }).click()
  await expect(page.getByText('Browser notifications are off for this device.')).toBeVisible()
  expect(actions.map((x) => x.action)).toEqual(['status', 'remove'])
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
})

test('opening Arnite suggests browser alerts without invoking the permission prompt', async ({ page }) => {
  await openFixture(page)
  await page.goto('/')
  const reminder = page.getByRole('complementary', { name: 'Arnite permissions' })
  await expect(reminder.getByRole('link', { name: 'Browser alert settings' })).toBeVisible()
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
  await reminder.getByRole('button', { name: 'Not now' }).click()
  await page.reload()
  await expect(reminder).toHaveCount(0)
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
})

test('blocking alerts leads to browser settings and never requests permission again', async ({ page }) => {
  await openFixture(page)
  await signIn(page)
  await page.evaluate(() => {
    Object.defineProperty(window.Notification, 'permission', { configurable: true, value: 'denied' })
    window.dispatchEvent(new Event('focus'))
  })
  await page.getByRole('link', { name: 'Browser alert settings' }).click()
  await expect(page.getByText(/Notifications are blocked.*Site controls/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Turn on browser notifications' })).toHaveCount(0)
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
})

test('a signed-in reader missing acknowledgment sees the policy reminder before an alert offer', async ({ page }) => {
  await openFixture(page, { acknowledged: false })
  await signIn(page)
  await page.goto('/blog')
  const reminder = page.getByRole('complementary', { name: 'Arnite permissions' })
  await expect(reminder.getByRole('link', { name: 'Review account policies' })).toBeVisible()
  await expect(reminder.getByRole('link', { name: 'Privacy & Data Collection' })).toBeVisible()
  await expect(reminder.getByRole('link', { name: 'Browser alert settings' })).toHaveCount(0)
  expect(await page.evaluate(() => window.permissionRequests)).toBe(0)
})
test('on a second tab a throttled broadcast waits, preserves the form and never retries automatically', async ({ page }) => {
  await openFixture(page, { role:'owner' })
  let attempts = 0
  await page.route('**/api/push', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    attempts++
    return route.fulfill({ status:429, headers:{'Retry-After':'2'}, json:{ cooldown:true } })
  })
  await signIn(page)
  await page.goto('/push-editor')
  await page.getByLabel('Published article').selectOption(user.id)
  const send = page.getByRole('button', { name:'Send browser notification' })
  page.once('dialog', dialog => dialog.accept())
  await send.click()
  await expect(page.getByRole('timer')).toContainText('Next send in')
  await expect(send).toBeDisabled()
  await expect(send).toBeEnabled({ timeout:7000 })
  await expect(page.getByLabel('Published article')).toHaveValue(user.id)
  expect(attempts).toBe(1)
})

test('opening the sender during the cooldown fetches owner activity and blocks submission', async ({ page }) => {
  const actions = await openFixture(page, { role:'owner' })
  await page.route('https://arnite-test.example/rest/v1/rpc/arnite_owner_notification_activity**', route =>
    route.fulfill({ json:[{ channel:'browser', at:new Date(Date.now()-30000).toISOString(), attempted:4, accepted:3 }] }))
  await signIn(page)
  await page.goto('/push-editor')
  await page.getByLabel('Published article').selectOption(user.id)
  await expect(page.getByRole('timer')).toContainText('Next send in 4:')
  await expect(page.getByText(/3 of 4 browsers/)).toBeVisible()
  await expect(page.getByRole('button', { name:'Send browser notification' })).toBeDisabled()
  expect(actions).toHaveLength(0)
})

test('Notification Editor opens a limited workspace without staff, email or editorial access', async ({ page }) => {
  await openFixture(page, { role: 'notification_editor' })
  let ownerHistory = 0
  await page.route('https://arnite-test.example/rest/v1/rpc/arnite_owner_notification_activity**', route => {
    ownerHistory++
    return route.fulfill({ status: 403 })
  })
  await signIn(page)
  await expect(page.getByText('Notification Editor', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open admin panel' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Browser notification sender' }).click()
  await expect(page.getByRole('heading', { name: 'Browser notification sender' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to account' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to admin' })).toHaveCount(0)
  expect(ownerHistory).toBe(0)
  for (const path of ['/admin','/editor','/site-editor','/newsletter-admin']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: 'Not authorised' })).toBeVisible()
  }
})
