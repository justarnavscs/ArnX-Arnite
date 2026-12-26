import { expect, test } from '@playwright/test'

const actor = { id: '10000000-0000-4000-8000-000000000001', email: 'staff@example.test', aud:'authenticated' }
const id = i => '20000000-0000-4000-8000-' + String(i).padStart(12,'0')
const profile = (i, role='commenter', display_name='Member ' + String(i).padStart(3,'0')) => ({
  id:id(i), email:'member'+i+'@example.test', role, display_name, created_at: new Date(Date.UTC(2026,11,1,0,i)).toISOString(),
})

async function login(page, fixtures) {
  const calls=[]
  await page.route('https://arnite-test.example/**', route => {
    const url=new URL(route.request().url())
    if (url.pathname.endsWith('/token')) return route.fulfill({json:{ user:actor, access_token:'fixture-access-token', refresh_token:'fixture-refresh-token', expires_in:3600 }})
    if (url.pathname.endsWith('/arnite_account_acknowledgments')) return route.fulfill({json:[{policy_version:'2026-12-14'}]})
    if (url.pathname.endsWith('/arnite_profiles') && url.searchParams.has('id')) return route.fulfill({json:{ role:'admin', display_name:'Fixture admin' }})
    if (url.pathname.endsWith('/arnite_profiles')) {
      calls.push(Object.fromEntries(url.searchParams))
      let rows=fixtures.slice()
      const filter=url.searchParams.get('role')
      if (filter) rows=rows.filter(r=>r.role===filter.slice(3))
      const column=url.searchParams.get('email')?'email':url.searchParams.get('display_name')?'display_name':null
      if (column) {
        const needle=url.searchParams.get(column).replace(/^ilike\.%|%$/g,'').toLowerCase()
        rows=rows.filter(r=>r[column].toLowerCase().includes(needle))
      }
      const [key,direction]=(url.searchParams.get('order')||'created_at.desc').split(',')[0].split('.')
      rows.sort((a,b)=>a[key].localeCompare(b[key])*(direction==='asc'?1:-1))
      const offset=Number(url.searchParams.get('offset')||0), limit=Number(url.searchParams.get('limit')||200)
      return route.fulfill({json:rows.slice(offset,offset+limit)})
    }
    return route.abort()
  })
  await page.goto('/signin')
  await page.getByLabel('Email',{exact:true}).fill(actor.email)
  await page.getByLabel('Password',{exact:true}).fill('Fixture-Password-123!')
  await page.getByRole('button',{name:'Log in',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Your account'})).toBeVisible()
  await page.goto('/admin')
  await page.getByRole('button',{name:'Users',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Admin panel'})).toBeVisible()
  return calls
}

test('role filter and sorting work immediately for a small directory with paginated results', async ({page})=>{
  const fixtures=Array.from({length:36},(_,i)=>profile(i, i===2||i===3?'admin':i===4?'moderator':'commenter'))
  const calls=await login(page,fixtures)
  const table=page.getByRole('table')
  await expect(table.getByRole('row')).toHaveCount(26)
  const initialCalls = calls.length
  expect(initialCalls).toBeGreaterThan(0)
  await page.getByRole('button',{name:'Next page'}).click()
  await expect(table.getByRole('row')).toHaveCount(12)
  await expect(page.getByRole('button',{name:'Next page'})).toBeDisabled()
  await page.getByLabel('Filter by role').selectOption('admin')
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(table.getByText('Member 002')).toBeVisible()
  await expect(table.getByText('Member 035')).toHaveCount(0)
  await page.getByLabel('Sort users').selectOption('nameAsc')
  await expect(table.getByRole('row').nth(1)).toContainText('Member 002')
  await page.getByLabel('Search field').selectOption('email')
  await page.getByLabel('Search users').fill('member3@')
  await expect(table.getByRole('row')).toHaveCount(2)
  await expect(table.getByText('Member 003')).toBeVisible()
  await page.getByRole('button',{name:'Clear filters'}).click()
  await expect(table.getByRole('row')).toHaveCount(26)
  expect(calls).toHaveLength(initialCalls)
  await page.setViewportSize({width:320,height:760})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.body.scrollWidth<=innerWidth)).toBe(true)
  const region=page.getByRole('region',{name:'Scrollable user directory'})
  await expect(region).toHaveAttribute('tabindex','0')
  expect(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth)).toBe(true)
  await page.getByLabel('Sort users').selectOption('nameAsc')
  await expect(table.locator('tbody td:nth-child(4) span').filter({hasText:/^Moderator$/})).toBeVisible()
  await expect(table.locator('tbody td:nth-child(4) span').filter({hasText:/^Commenter$/}).first()).toBeVisible()
  const rows=table.locator('tbody tr')
  const layout=await rows.evaluateAll(elements=>elements.map(row=>{
    const date=row.cells[2], badge=row.cells[3].querySelector('span'), select=row.cells[4].querySelector('button')
    const rectCount=el=>{const range=document.createRange();range.selectNodeContents(el);return range.getClientRects().length}
    return {dateLines:rectCount(date),badgeLines:rectCount(badge),dateWrap:getComputedStyle(date).whiteSpace,badgeWrap:getComputedStyle(badge).whiteSpace,dateSize:parseFloat(getComputedStyle(date).fontSize),badgeSize:parseFloat(getComputedStyle(badge).fontSize),selectHeight:select?.getBoundingClientRect().height}
  }))
  expect(layout.length).toBe(25)
  expect(layout.every(row=>row.dateLines===1 && row.badgeLines===1 && row.dateWrap==='nowrap' && row.badgeWrap==='nowrap' && row.dateSize>=14 && row.badgeSize>=12 && (row.selectHeight===undefined || row.selectHeight>=44))).toBe(true)
  const manage=page.getByRole('button',{name:'Manage Member 000'})
  await expect(manage).toHaveAttribute('aria-expanded','false')
  await manage.click()
  await expect(page.getByLabel('Role for Member 000')).toBeVisible()
  expect(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
  await manage.click()
  await expect(page.getByLabel('Role for Member 000')).toHaveCount(0)
})

test('large directory role filter finds admins beyond the overview sample with a bounded query', async ({page})=>{
  const fixtures=Array.from({length:205},(_,i)=>profile(i,i===0?'admin':'commenter',i===0?'Old admin':'Member '+i))
  const calls=await login(page,fixtures)
  const table=page.getByRole('table')
  await expect(table.getByRole('row')).toHaveCount(26)
  await expect(table.getByText('Old admin')).toHaveCount(0)
  await page.getByLabel('Filter by role').selectOption('admin')
  await expect(table.getByText('Old admin')).toBeVisible()
  await expect(table.getByRole('row')).toHaveCount(2)
  await expect(page.getByRole('button',{name:'Next page'})).toBeDisabled()
  expect(calls.some(q=>q.role==='eq.admin' && Number(q.limit)===26)).toBe(true)
  await page.getByLabel('Sort users').selectOption('emailAsc')
  await expect.poll(()=>calls.some(q=>q.role==='eq.admin' && q.order.startsWith('email.asc'))).toBe(true)
  await page.getByLabel('Search field').selectOption('email')
  await page.getByLabel('Search users').fill('member0@')
  await expect.poll(()=>calls.some(q=>q.role==='eq.admin' && q.email==='ilike.%member0@%')).toBe(true)
  await expect(table.getByText('Old admin')).toBeVisible()
})
