import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import Link from '../components/Link'
import AdminAccountControls from './AdminAccountControls'
import StaffRoleReview from './StaffRoleReview'
import { accountControlRequest } from './account-control-client.js'
import NotificationActivity from '../admin/NotificationActivity'
import TrafficAnalytics from '../admin/TrafficAnalytics'
import DriveConnection from '../admin/DriveConnection'
import { SecurityActivityList } from './SecurityActivity'
import { authResult, supabase } from '../lib/supabase'
import { useAuth } from './authContext'
import { assignableRoles, roleName, roleSummary, coownerFeatureEnabled, isCoowner, isManagingDirector, managingDirectorFeatureEnabled, staffModerationFeatureEnabled, canShowDirectAccountModeration } from './roles'
import { Alert, Shell } from './ui'

const PAGE_SIZE = 25
const staffDirectoryEnabled = import.meta.env.VITE_ARNITE_STAFF_DIRECTORY_ENABLED === 'true'
const DIRECTORY_FIELDS = 'id, email, display_name, created_at, role'
const DIRECTORY_SORT = Object.freeze({
  newest: ['created_at', false],
  oldest: ['created_at', true],
  nameAsc: ['display_name', true],
  nameDesc: ['display_name', false],
  emailAsc: ['email', true],
})
const mapDirectoryRow = (row) => ({
  uid: row.id, email: row.email, displayName: row.display_name, createdAt: row.created_at, lastSignInAt: row.last_sign_in_at, role: row.role,
})
const fieldFor = (filter, term) => filter==='email' || (filter==='auto' && term.includes('@')) ? 'email' : 'display_name'
const rowValue = (row, column) => (column==='created_at' ? row.createdAt : column==='display_name' ? row.displayName : row.email) || ''

async function readProtectedDirectory({ roleFilter='all', sort='newest', pageOffset=0, pageLimit=200, term='', searchField='auto', signal }) {
  let query=supabase.rpc('arnite_staff_directory_page',{role_filter:roleFilter,sort_key:sort,search_term:term,search_field:searchField,page_offset:pageOffset,page_limit:pageLimit})
  if (signal) query=query.abortSignal(signal)
  const values=authResult(await query)
  if (!Array.isArray(values)) throw new Error('Directory unavailable')
  return values.map(mapDirectoryRow)
}

async function fetchDirectoryPage({ roleFilter, sort, page, term, searchField, signal }) {
  if(staffDirectoryEnabled) {
    const rows=await readProtectedDirectory({roleFilter,sort,pageOffset:page*PAGE_SIZE,pageLimit:PAGE_SIZE+1,term,searchField,signal})
    return {status:'ready',rows:rows.slice(0,PAGE_SIZE),hasNext:rows.length>PAGE_SIZE}
  }
  const [column, ascending] = DIRECTORY_SORT[sort]
  let query = supabase.from('arnite_profiles').select(DIRECTORY_FIELDS)
    .order(column, { ascending }).order('id', { ascending: true })
  if (roleFilter!=='all') query = query.eq('role', roleFilter)
  if (term) {
    // Use the typed SDK field filter, rather than interpolating into raw .or() grammar.
    const pattern = '%' + term.replace(/[\\%_*]/g, match => '\\' + match) + '%'
    query = query.ilike(fieldFor(searchField, term), pattern)
  }
  const offset = page * PAGE_SIZE
  const values = authResult(await query.range(offset, offset + PAGE_SIZE).abortSignal(signal))
  if (!Array.isArray(values)) throw new Error('Directory unavailable')
  return { status:'ready', rows:values.slice(0,PAGE_SIZE).map(mapDirectoryRow), hasNext:values.length>PAGE_SIZE }
}

async function fetchDirectory() {
  try {
    if(staffDirectoryEnabled) {
      const ready=authResult(await supabase.rpc('arnite_staff_directory_ready'))
      if (ready!==true) throw new Error('Directory not ready')
      return {status:'ready',users:await readProtectedDirectory({})}
    }
    const rows = authResult(await supabase.from('arnite_profiles')
      .select(DIRECTORY_FIELDS).order('created_at', { ascending: false }).order('id', { ascending: true }).limit(200))
    return {
      status: 'ready',
      users: rows.map(mapDirectoryRow),
    }
  } catch(error) {
    return { status:error?.code==='PT428'?'mfa':'error', users: [] }
  }
}

const PILL = {
  owner: 'bg-[#252421] text-white',
  co_owner: 'bg-[#183e55] text-white',
  managing_director: 'bg-[#fce3b2] text-[#673900]',
  admin: 'bg-[#e7dac8] text-[#624724]',
  writer: 'bg-[#e8efe7] text-[#3b593b]',
  moderator: 'bg-[#e8efef] text-[#3b5353]',
  commenter: 'bg-[#eae1f5] text-[#51336e]',
  viewer: 'bg-[#e5e7eb] text-[#374151]',
  user: 'bg-black/5 text-[#68645e]',
}

const roleBadge = value => 'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold '+(Object.hasOwn(PILL,value)?PILL[value]:PILL.user)

function RoleHierarchy() {
  const rows = [
    ['Site authority', ['owner', ...(coownerFeatureEnabled ? ['co_owner'] : [])]],
    ['Management & publication', [...(managingDirectorFeatureEnabled ? ['managing_director'] : []), 'admin']],
    ['Specialist roles', ['moderator','writer']],
    ['Community access', ['commenter','viewer']],
  ]
  return <section aria-labelledby="role-hierarchy" className="mt-4 rounded-2xl border border-black/10 bg-white/70 p-4 shadow-sm">
    <h2 id="role-hierarchy" className="font-semibold text-[#252421]">Role hierarchy</h2>
    <p className="mt-1 text-xs leading-5 text-[#68645e]">Highest authority first. Editorial and moderation roles have distinct permissions; this is a guide, not an inheritance rule.</p>
    <ol className="mt-3 grid gap-2 sm:grid-cols-2">
      {rows.map(([label,values]) => <li key={label} className="min-w-0 rounded-xl border border-black/10 bg-white/75 p-2.5">
        <h3 className="text-xs font-semibold text-[#68645e]">{label}</h3>
        <div className="mt-1.5 flex flex-wrap gap-1.5">{values.map(value => <span key={value} className={roleBadge(value)}>{roleName(value)}</span>)}</div>
      </li>)}
    </ol>
    <details className="mt-2 text-sm"><summary className="min-h-11 cursor-pointer py-3 font-semibold focus-visible:outline-2">What each role can do</summary>
      <dl className="space-y-2">{rows.flatMap(([,values])=>values).map(value=><div key={value}><dt className="font-bold">{roleName(value)}</dt><dd className="text-[#68645e]">{roleSummary(value)}</dd></div>)}</dl>
    </details>
  </section>
}

const overviewCard = 'min-w-0 rounded-[1.35rem] border border-white/10 bg-[#1d3042] bg-[linear-gradient(145deg,#263d50_0%,#172635_78%)] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,.08)] sm:p-5'
const overviewTitle = 'text-sm font-medium text-[#c8d4e0]'
const overviewValue = 'mt-2 text-3xl font-semibold tracking-tight text-[#f7fbff] tabular-nums'

function AdminOverview({ data, role }) {
  const ready = data.status === 'ready'
  const total = data.users.length
  const owners = data.users.filter((item) => item.role === 'owner').length
  const admins = data.users.filter((item) => item.role === 'admin').length
  const editors = data.users.filter((item) => ['writer', 'moderator'].includes(item.role)).length
  const staff = owners + admins + editors
  const share = ready && total ? Math.round(100 * staff / total) : null
  const count = (value) => ready ? String(value) : '—'
  const groups = [['Owners and admins', owners + admins], ['Writers and moderators', editors], ['Other members', total - staff]]

  return (
    <section aria-labelledby="admin-overview" className="rounded-[1.75rem] border border-[#314356] bg-[#101c29] bg-[radial-gradient(ellipse_at_top_left,#233d55_0%,#101c29_58%)] p-4 text-[#f7fbff] shadow-[0_18px_42px_-32px_#1a3046] sm:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.18em] text-[#d8bb8b]">The Studio ArnX</p>
          <h2 id="admin-overview" className="mt-1 text-2xl font-semibold tracking-tight">Admin overview</h2>
        </div>
        <span role="status" className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[#c8d4e0]">
          {ready ? 'Latest loaded directory' : data.status === 'error' || data.status==='mfa' ? 'Directory unavailable' : 'Loading directory…'}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={overviewCard}>
          <h3 className={overviewTitle}>Recent profiles</h3>
          <p className={overviewValue}>{count(total)}</p>
          <p className="mt-1 text-xs leading-relaxed text-[#c8d4e0]">Up to 200 visible directory entries, not a site-wide total.</p>
          <dl className="mt-4 space-y-3">
            {groups.map(([label, value]) => (
              <div key={label}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <dt className="text-[#c8d4e0]">{label}</dt><dd className="font-semibold tabular-nums">{count(value)}</dd>
                </div>
                <svg aria-hidden="true" viewBox="0 0 100 4" preserveAspectRatio="none" className="h-1.5 w-full overflow-hidden rounded-full">
                  <rect width="100" height="4" rx="2" fill="#40566b" />
                  {ready && total > 0 && value > 0 && <rect width={100 * value / total} height="4" rx="2" fill="#9ed9f7" />}
                </svg>
              </div>
            ))}
          </dl>
        </div>
        <div className={overviewCard}>
          <h3 className={overviewTitle}>Recent admins</h3>
          <p className={overviewValue}>{count(admins)}</p>
          <dl className="mt-5 divide-y divide-white/10 text-sm">
            <div className="flex justify-between gap-2 py-3"><dt className="text-[#c8d4e0]">Owners</dt><dd className="font-semibold tabular-nums">{count(owners)}</dd></div>
            <div className="flex justify-between gap-2 py-3"><dt className="text-[#c8d4e0]">Writers and moderators</dt><dd className="font-semibold tabular-nums">{count(editors)}</dd></div>
          </dl>
        </div>
        <div className={overviewCard}>
          <h3 className={overviewTitle}>Staff share</h3>
          <div className="mx-auto mt-2 max-w-44">
            <svg aria-hidden="true" viewBox="0 0 160 92" className="block w-full">
              <path d="M 14 80 A 66 66 0 0 1 146 80" pathLength="100" fill="none" stroke="#40566b" strokeWidth="10" strokeLinecap="round" />
              {share !== null && share > 0 && <path d="M 14 80 A 66 66 0 0 1 146 80" pathLength="100" fill="none" stroke="#9ed9f7" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${share} 100`} />}
            </svg>
          </div>
          <p className="-mt-8 text-center text-3xl font-semibold tabular-nums" aria-label="Staff share of loaded profiles">{share === null ? '—' : `${share}%`}</p>
          <p className="mt-3 text-center text-xs leading-relaxed text-[#c8d4e0]">{ready ? `${staff} of ${total} loaded profiles with staff roles` : 'Waiting for verified directory data'}</p>
        </div>
        <div className={overviewCard}>
          <h3 className={overviewTitle}>Your role</h3>
          <p className={overviewValue}>{roleName(role)}</p>
          <p className="mt-3 text-sm leading-relaxed text-[#c8d4e0]">{roleSummary(role)}</p>
          <Link href="/account" className="mt-4 inline-flex min-h-11 items-center rounded-full border border-[#a9bed0]/40 bg-white/5 px-4 text-sm font-semibold text-[#f7fbff] transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9ed9f7] motion-safe:active:scale-[.97]">Account settings <span aria-hidden="true" className="ml-2">↗</span></Link>
        </div>
      </div>
    </section>
  )
}

export default function AdminPanel() {
  const { user, role } = useAuth()
  return <AdminPanelForActor key={JSON.stringify([user?.id ?? null, role ?? null])} user={user} role={role} />
}

function AdminPanelForActor({user, role}) {
  const isOwner = role === 'owner'
  const delegated = isCoowner(role)
  const canMutateRoles = isOwner || role === 'admin' || delegated
  const director = staffDirectoryEnabled && isManagingDirector(role)
  const isStaff = canMutateRoles || director
  const canRequestModeration = isOwner || (staffModerationFeatureEnabled && (role==='admin' || delegated || director))

  const hasDrive=isOwner && import.meta.env.VITE_ARNITE_DRIVE_OAUTH_UI === 'true'
  const hasTraffic=isOwner && import.meta.env.VITE_ARNITE_OWNER_TRAFFIC_SNAPSHOT_ENABLED === 'true'
  const [section,setSection]=useState(()=>hasDrive && ['#drive-connected','#drive-unavailable'].includes(window.location.hash)?'drive':'overview')
  const [visited,setVisited]=useState(()=>new Set([section]))
  function chooseSection(next) {
    setSection(next)
    setVisited(previous=>new Set([...previous,next]))
  }
  const sections = [['overview','Admin overview'],['users','Users'], ...(hasDrive?[['drive','Private Google Drive authorization']]:[]), ...(hasTraffic?[['traffic','Website traffic']]:[]),
    ...(isOwner?[['notifications','Notification activity'],['security','Site-wide account activity'],['network','Network blocks']]:[])]
  const sectionStyle='flex min-h-11 min-w-0 items-center justify-center rounded-xl border border-black/15 bg-white/70 px-3 py-2 text-center text-sm font-semibold text-[#252421] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#806342] motion-safe:active:scale-[.97]'
  const [data, setData] = useState({ status: 'loading', users: [] })
  const [reload, setReload] = useState(0)
  const [controls, setControls] = useState(null)
  const [generalControls, setGeneralControls] = useState(null)
  const [search, setSearch] = useState('')
  const [searchField, setSearchField] = useState('auto')
  const [roleFilter, setRoleFilter] = useState('all')
  const [sort, setSort] = useState('newest')
  const [page, setPage] = useState(0)
  const [serverPage, setServerPage] = useState({ key:'', status:'loading', rows:[], hasNext:false })
  const [busyUid, setBusyUid] = useState(null)
  const [managedUid, setManagedUid] = useState(null)
  const [staffReview, setStaffReview] = useState(null)
  const staffTrigger = useRef(null)
  const [message, setMessage] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    if (!isStaff) return undefined
    let alive = true
    fetchDirectory().then((next) => { if (alive) setData(next) })
    return () => { alive = false }
  }, [isStaff, reload])

  const term = search.trim().slice(0,80)
  // Once the existing sample is full, query the entire authorized directory
  // in bounded pages rather than silently excluding older matching accounts.
  const largeDirectory = data.status==='ready' && (staffDirectoryEnabled || data.users.length>=200)
  const requestKey = JSON.stringify([reload, roleFilter, sort, page, term, searchField])
  useEffect(() => {
    if (!isStaff || !largeDirectory) return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void fetchDirectoryPage({ roleFilter, sort, page, term, searchField, signal:controller.signal }).then(next => {
        if (!controller.signal.aborted) setServerPage({ ...next, key:requestKey })
      }).catch(error => {
        if (!controller.signal.aborted) setServerPage({ key:requestKey, status:error?.code==='PT428'?'mfa':'error', rows:[], hasNext:false })
      })
    }, term ? 250 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [isStaff, largeDirectory, roleFilter, sort, page, term, searchField, requestKey])
  const localRows = useMemo(() => {
    const [column, ascending] = DIRECTORY_SORT[sort]
    const searchColumn = fieldFor(searchField, term)
    return data.users.filter(u => (roleFilter==='all' || u.role===roleFilter) &&
      (!term || rowValue(u, searchColumn).toLowerCase().includes(term.toLowerCase())))
      .sort((a,b) => {
        const comparison = rowValue(a,column).localeCompare(rowValue(b,column))
        return comparison===0 ? a.uid.localeCompare(b.uid) : ascending ? comparison : -comparison
      })
  }, [data, term, roleFilter, sort, searchField])
  const localOffset = page * PAGE_SIZE
  const currentPage = !largeDirectory ? {
    status:data.status, rows:localRows.slice(localOffset, localOffset + PAGE_SIZE), hasNext:localRows.length>localOffset+PAGE_SIZE,
  } : serverPage.key===requestKey ? serverPage : { status:'loading', rows:[], hasNext:false }
  const { rows, hasNext, status: tableStatus } = currentPage

  const controlsKey = JSON.stringify(rows.map(u => u.uid))
  useEffect(() => {
    if (!canRequestModeration || !user?.id || tableStatus !== 'ready') return undefined
    let alive = true
    async function checkControls() {
      try {
        const state = await accountControlRequest(user.id,{ targets: JSON.parse(controlsKey) })
        if (alive) setControls({ actor: user.id, key: controlsKey, version: reload, value: state?.enabled === true && state.canary === true && Array.isArray(state.allowed_ids) && Array.isArray(state.restrictions) ? state : null })
      } catch {
        if (alive) setControls({ actor: user.id, key: controlsKey, version: reload, value: null })
      }
    }
    async function checkGeneral() {
      try {
        const state=await accountControlRequest(user.id,{targets:JSON.parse(controlsKey)},'general')
        if(alive)setGeneralControls({actor:user.id,key:controlsKey,version:reload,value:state?.enabled===true&&state.scope==='native-provider-and-existing-session-revocation'&&Array.isArray(state.allowed_ids)&&Array.isArray(state.restrictions)?state:null})
      }catch{if(alive)setGeneralControls({actor:user.id,key:controlsKey,version:reload,value:null})}
    }
    if(isOwner)void checkControls()
    void checkGeneral()
    return () => { alive = false }
  }, [isOwner, canRequestModeration, user?.id, controlsKey, reload, tableStatus])
  const activeControls = isOwner && controls?.actor === user?.id && controls?.key === controlsKey && controls?.version === reload ? controls?.value : null

  const activeGeneral=canRequestModeration&&generalControls?.actor===user?.id&&generalControls?.key===controlsKey&&generalControls?.version===reload?generalControls?.value:null

  function refreshDirectory() {
    setData({ status:'loading', users:[] })
    setPage(0)
    setReload(n => n + 1)
  }

  if (!isStaff && isManagingDirector(role) && staffModerationFeatureEnabled) return <MdModerationPanel user={user} />
  if (!isStaff) {
    return (
      <Shell title="Not authorised" subtitle="This area is restricted to authorised staff.">
        <Link href="/account" className="text-sm font-semibold text-[#806342] underline">Back to your account</Link>
      </Shell>
    )
  }

  function changeCoowner(target, promote, event) {
    if (!coownerFeatureEnabled || !isOwner || target.uid === user.id || target.role !== (promote ? 'admin' : 'co_owner')) return
    staffTrigger.current=event.currentTarget
    setMessage(''); setSuccess('')
    setStaffReview({kind:'co_owner',target,promote})
  }

  function changeManagingDirector(target, promote, event) {
    if (!managingDirectorFeatureEnabled || !isOwner || target.uid === user.id || target.role !== (promote ? 'admin' : 'managing_director')) return
    staffTrigger.current=event.currentTarget
    setMessage(''); setSuccess('')
    setStaffReview({kind:'managing_director',target,promote})
  }

  async function setRole(uid, newRole) {
    if (!canMutateRoles || uid === user.id || !assignableRoles.includes(newRole) || (!isOwner && !delegated && newRole === 'writer')) return
    setBusyUid(uid)
    setMessage('')
    setSuccess('')
    try {
      authResult(await supabase.rpc('arnite_set_role', { target: uid, new_role: newRole }))
      setSuccess(`Role updated to ${roleName(newRole)}.`)
      refreshDirectory()
    } catch (error) {
      setMessage(error?.code === 'PT428' ? 'Verify a fresh authenticator in Your account, then review this role change again.' : error?.code === 'PT429' ? 'Too many role changes. Wait a minute and try again.' : 'That role change was rejected. Refresh and check your permissions.')
    } finally {
      setBusyUid(null)
    }
  }

  return (
    <Shell wide title="Admin panel" subtitle={`Signed in as ${roleName(role).toLowerCase()} · ${user.email}`}>
      <nav aria-label="Admin sections" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {sections.map(([id,label])=><button key={id} type="button" aria-pressed={section===id} aria-controls={'admin-section-'+id} className={sectionStyle+' aria-pressed:border-[#253e54] aria-pressed:bg-[#253e54] aria-pressed:text-white'} onClick={()=>chooseSection(id)}>{label}</button>)}
        <Link href="/account" className={sectionStyle}>Your account</Link>
        {(isOwner || delegated || director) && <Link href="/site-editor" className={sectionStyle}>Visual site editor</Link>}
        {isOwner && <Link href="/push-editor" className={sectionStyle}>Browser notification sender</Link>}
        {isOwner && <Link href="/newsletter-admin" className={sectionStyle}>Email campaign sender</Link>}
        <Link href="/editor" className={sectionStyle}>Blog editor</Link>
      </nav>

      {data.status === 'error' && <Alert>Couldn’t load users. Refresh to try again.</Alert>}
      {data.status === 'mfa' && <Alert>Verify your authenticator in <Link href="/account">Your account</Link>, then return and refresh to unlock the staff directory.</Alert>}
      <div id="admin-section-overview" hidden={section!=='overview'}>
        <AdminOverview data={data} role={role} />
        <RoleHierarchy />
      </div>
      {hasDrive && <div id="admin-section-drive" hidden={section!=='drive'}>{visited.has('drive') && <DriveConnection key={user.id} ownerId={user.id} />}</div>}
      {hasTraffic && <div id="admin-section-traffic" hidden={section!=='traffic'}>{visited.has('traffic') && <TrafficAnalytics key={user.id} />}</div>}
      {isOwner && <div id="admin-section-notifications" hidden={section!=='notifications'}>{visited.has('notifications') && <NotificationActivity key={reload} />}</div>}
      {isOwner && <div id="admin-section-security" hidden={section!=='security'}>{visited.has('security') && <SecurityActivityList userId={user.id} siteWide />}</div>}

      {isOwner && (
        <div id="admin-section-network" hidden={section!=='network'}><section aria-labelledby="network-blocks" className="mt-8 rounded-2xl border border-black/10 bg-white p-5">
          <h2 id="network-blocks" className="text-lg font-black">Network blocks</h2>
          <p className="mt-2 max-w-prose text-sm leading-6">
            Block an address on Arnite through Vercel’s firewall. Vercel checks your access separately.
            A project IP block stays in effect until removed. An IP can be shared by several people;
            use account moderation instead when the issue is with one account.
          </p>
          <a href="https://vercel.com/justarnavscs-projects/arnite/firewall/rules" target="_blank" rel="noopener noreferrer"
            className="mt-2 inline-flex min-h-11 items-center rounded-full border border-black/20 px-4 text-sm font-bold underline">
            Manage IP blocks in Vercel <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </section></div>
      )}

      <div id="admin-section-users" hidden={section!=='users'}>
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-black">Users</h2><button type="button" onClick={refreshDirectory} className={sectionStyle}>Refresh</button></div>
      {activeGeneral && <p className="mt-2 rounded-xl border border-amber-700/20 bg-amber-50 p-3 text-sm">{staffModerationFeatureEnabled?'Account controls are authorized by the server for your current role.':'Ordinary member native controls: only Viewer and Commenter.'} Preissued JWTs may retain direct API access until expiry; pending or concurrent sign-ins may leave device access possible. A confirmed result verifies provider restriction and existing-session revocation transaction, not universal instant access denial.</p>}
      {activeControls && <p className="mt-2 rounded-xl border border-amber-700/20 bg-amber-50 p-3 text-sm">Account controls are limited to three synthetic test accounts. Confirmed actions verify the provider restriction and existing-session revocation transaction. This does not guarantee that an in-flight sign-in left no concurrent device session. Unconfirmed actions need reconciliation.</p>}
      <p className="mt-2 text-sm text-[#68645e]">{director?'Directory access does not grant staff role changes. Only separately authorised account moderation may be available.':'Only the owner can grant or revoke Writer. The owner account is locked.'}</p>

      <div className="mt-4 space-y-4">
        <Alert>{message}</Alert>
        {isOwner && staffReview && <StaffRoleReview key={staffReview.target.uid+':'+staffReview.kind+':'+staffReview.promote} actorId={user.id} review={staffReview} restoreFocus={staffTrigger}
          onCancel={() => setStaffReview(null)}
          onChanged={() => {
            const label=staffReview.kind==='co_owner'?'Co-owner':'Managing Director'
            setSuccess(staffReview.promote ? label+' assigned.' : label+' revoked; Admin retained.')
            setStaffReview(null); refreshDirectory()
          }} />}
        {success && <Alert kind="info">{success}</Alert>}
        {tableStatus === 'error' && data.status !== 'error' && <Alert>Couldn’t load users. Refresh to try again.</Alert>}
        {tableStatus === 'mfa' && data.status !== 'mfa' && <Alert>Verify your authenticator in <Link href="/account">Your account</Link>, then return and refresh.</Alert>}
        <div className="grid gap-3 rounded-2xl border border-black/10 bg-white/60 p-4 sm:grid-cols-2">
          <label className="text-sm font-semibold">Filter by role
            <select aria-label="Filter by role" value={roleFilter} onChange={e => { setRoleFilter(e.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded-xl border border-black/15 bg-white px-3">
              <option value="all">All users</option>
              {['owner', ...(coownerFeatureEnabled ? ['co_owner'] : []), ...(managingDirectorFeatureEnabled ? ['managing_director'] : []), ...assignableRoles].map(value => <option key={value} value={value}>{roleName(value)}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold">Sort users
            <select aria-label="Sort users" value={sort} onChange={e => { setSort(e.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded-xl border border-black/15 bg-white px-3">
              <option value="newest">{staffDirectoryEnabled?'Latest sign-in first':'Newest first'}</option><option value="oldest">{staffDirectoryEnabled?'Oldest sign-in first':'Oldest first'}</option>
              <option value="nameAsc">Name A–Z</option><option value="nameDesc">Name Z–A</option><option value="emailAsc">Email A–Z</option>
            </select>
          </label>
          <label className="text-sm font-semibold">Search users
            <input type="search" aria-label="Search users" placeholder="Name or email address" maxLength={80} value={search}
              onChange={e => { setSearch(e.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded-xl border border-black/15 bg-white px-3 text-sm" />
          </label>
          <label className="text-sm font-semibold">Search field
            <select aria-label="Search field" value={searchField} onChange={e => { setSearchField(e.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded-xl border border-black/15 bg-white px-3">
              <option value="auto">Auto (name or full email)</option><option value="name">Name</option><option value="email">Email</option>
            </select>
          </label>
          <button type="button" className="min-h-11 text-left text-sm font-semibold underline" onClick={() => { setRoleFilter('all'); setSort('newest'); setSearch(''); setSearchField('auto'); setPage(0) }}>Clear filters</button>
        </div>
        <p role="status" className="text-sm text-[#68645e]">{tableStatus==='loading' ? 'Loading directory page…' : tableStatus==='error' || tableStatus==='mfa' ? 'Directory unavailable.' : `Page ${page+1} · ${rows.length} users shown`}</p>
        <div role="region" aria-label="Scrollable user directory" tabIndex={0} className="w-full min-w-0 max-w-full rounded-2xl border border-black/10 bg-white/60 focus-visible:outline-2 focus-visible:outline-[#806342]">
          <table role="table" className="w-full table-fixed text-left text-sm max-md:block">
            <colgroup className="max-md:hidden"><col className="w-[21%]" /><col className="w-[29%]" /><col className="w-[14%]" /><col className="w-[20%]" /><col className="w-[16%]" /></colgroup>
            <thead className="border-b border-black/10 text-xs uppercase tracking-[.12em] text-[#806342] max-md:sr-only">
              <tr role="row"><th scope="col" className="px-3 py-3">Name</th><th scope="col" className="px-3 py-3">Email</th><th scope="col" className="whitespace-nowrap px-3 py-3">{staffDirectoryEnabled?'Last sign-in':'Joined'}</th><th scope="col" className="whitespace-nowrap px-3 py-3">Role</th><th scope="col" className="whitespace-nowrap px-3 py-3 text-right">Manage</th></tr>
            </thead>
            <tbody role="rowgroup" className="max-md:block">
              {tableStatus === 'loading' && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={5}>Loading…</td></tr>}
              {tableStatus === 'ready' && rows.length === 0 && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={5}>No users found.</td></tr>}
              {rows.map((u) => {
                const canCoowner=coownerFeatureEnabled && isOwner && u.uid!==user.id && ['admin','co_owner'].includes(u.role)
                const canMd=managingDirectorFeatureEnabled && isOwner && u.uid!==user.id && ['admin','managing_director'].includes(u.role)
                const canRole=canMutateRoles && u.uid!==user.id && u.role!=='owner' && assignableRoles.includes(u.role) && (isOwner || delegated || !['admin','writer'].includes(u.role))
                const canary=activeControls?.allowed_ids.includes(u.uid)
                const canModerate=(canary || (activeGeneral?.allowed_ids.includes(u.uid)&&canShowDirectAccountModeration(role,u.role))) && u.uid!==user.id && u.role!=='owner'
                const restriction=canModerate?(canary?activeControls:activeGeneral).restrictions.find(item=>item.id===u.uid):null
                const canManage=canCoowner || canMd || canRole || canModerate
                const opened=canManage && managedUid===u.uid
                const actionClass='min-h-11 rounded-xl border border-black/20 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50'
                return <Fragment key={u.uid}>
                  <tr role="row" className="border-b border-black/5 last:border-0 max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:px-3 max-md:py-3">
                    <td role="cell" className="px-3 py-3 font-semibold [overflow-wrap:anywhere] max-md:col-start-1 max-md:row-start-1 max-md:min-w-0 max-md:p-0">{u.displayName}</td>
                    <td role="cell" className="px-3 py-3 text-[#68645e] [overflow-wrap:anywhere] max-md:col-span-2 max-md:row-start-2 max-md:min-w-0 max-md:p-0">{u.email}</td>
                    <td role="cell" className="whitespace-nowrap px-3 py-3 text-sm tabular-nums text-[#68645e] max-md:col-start-1 max-md:row-start-3 max-md:self-center max-md:p-0">{staffDirectoryEnabled ? (u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleDateString('en-IN') : 'Never signed in') : new Date(u.createdAt).toLocaleDateString('en-IN')}</td>
                    <td role="cell" className="px-3 py-3 max-md:col-start-2 max-md:row-start-1 max-md:justify-self-end max-md:p-0">
                      <span className={roleBadge(u.role)}>{roleName(u.role)}</span>
                      {restriction && <p className="mt-1 break-words text-xs text-amber-900">{restriction.status==='banned'?'Banned':restriction.status==='suspended'?'Suspended':'Review required'}</p>}
                    </td>
                    <td role="cell" className="px-3 py-3 text-right max-md:col-start-2 max-md:row-start-3 max-md:p-0">
                      {canManage && <button type="button" aria-label={'Manage '+u.displayName} aria-expanded={opened} aria-controls={'user-actions-'+u.uid}
                        onClick={()=>setManagedUid(opened?null:u.uid)} disabled={busyUid!==null}
                        className="min-h-11 rounded-full border border-black/20 bg-white px-4 text-sm font-semibold disabled:opacity-50">{opened?'Close':'Manage'}</button>}
                    </td>
                  </tr>
                  {opened && <tr role="row" className="border-b border-black/10 max-md:block">
                    <td role="cell" colSpan={5} className="p-3 pt-1 max-md:block">
                      <section id={'user-actions-'+u.uid} aria-label={'Actions for '+u.displayName} className="min-w-0 rounded-xl border border-black/10 bg-white p-3">
                        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                          {canCoowner && <button type="button" aria-label={u.role==='admin'?'Assign Co-owner':'Revoke Co-owner'} className={actionClass} disabled={busyUid!==null} onClick={event=>void changeCoowner(u,u.role==='admin',event)}>{u.role==='admin'?'Assign Co-owner':'Revoke Co-owner'}</button>}
                          {canMd && <button type="button" aria-label={u.role==='admin'?'Assign Managing Director':'Revoke Managing Director'} className={actionClass} disabled={busyUid!==null} onClick={event=>void changeManagingDirector(u,u.role==='admin',event)}>{u.role==='admin'?'Assign MD':'Revoke MD'}</button>}
                          {canRole && <select aria-label={'Role for '+u.displayName} value={u.role} disabled={busyUid!==null}
                            className="min-h-11 w-full rounded-lg border border-black/20 bg-white px-2 text-sm"
                            onChange={event=>{
                              const next=event.target.value
                              if (window.confirm('Change '+u.displayName+' to '+roleName(next)+'?\n\n'+roleSummary(next))) void setRole(u.uid,next)
                            }}>
                            {assignableRoles.filter(value=>isOwner||delegated||value!=='writer').map(value=><option key={value} value={value}>{roleName(value)}</option>)}
                          </select>}
                        </div>
                        {canModerate && <div className="mt-3 border-t border-black/10 pt-3">
                          <AdminAccountControls key={user.id+u.uid} actor={user} actorRole={role} target={u} mode={canary?'canary':'general'} serverAuthorized={Boolean(!canary&&activeGeneral?.allowed_ids.includes(u.uid))} restriction={restriction} onUpdated={()=>setReload(n=>n+1)} />
                        </div>}
                      </section>
                    </td>
                  </tr>}
                </Fragment>
              })}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-3">
          <button type="button" disabled={page===0 || tableStatus==='loading'} onClick={() => setPage(n => n-1)} className="min-h-11 rounded-full border border-black/20 px-4 text-sm font-semibold disabled:opacity-50">Previous page</button>
          <button type="button" disabled={!hasNext || tableStatus!=='ready'} onClick={() => setPage(n => n+1)} className="min-h-11 rounded-full border border-black/20 px-4 text-sm font-semibold disabled:opacity-50">Next page</button>
        </div>
        {largeDirectory && <p className="text-xs text-[#68645e]">The overview above uses up to 200 profiles. The directory filters and pages search all profiles your role is authorized to view.</p>}
      </div></div>
    </Shell>
  )
}

function MdModerationPanel({user}){
  const [page,setPage]=useState(0),[reload,setReload]=useState(0),[view,setView]=useState(null),[opened,setOpened]=useState(null)
  const key=JSON.stringify([user.id,page,reload])
  useEffect(()=>{
    let alive=true
    async function load(){
      try{
        const directory=await accountControlRequest(user.id,{directory_page:page},'general')
        if(directory?.enabled!==true||directory.scope!=='native-provider-and-existing-session-revocation'||!Array.isArray(directory.rows)||directory.rows.length>26||!directory.rows.every(u=>['viewer','commenter'].includes(u.role)))throw Error('Unavailable')
        const rows=directory.rows.slice(0,25).map(mapDirectoryRow)
        const state=await accountControlRequest(user.id,{targets:rows.map(u=>u.uid)},'general')
        if(state?.enabled!==true||state.scope!=='native-provider-and-existing-session-revocation'||!Array.isArray(state.allowed_ids)||!Array.isArray(state.restrictions))throw Error('Unavailable')
        if(alive)setView({key,rows,hasNext:directory.rows.length>25,state})
      }catch{if(alive)setView({key,error:true})}
    }
    void load()
    return ()=>{alive=false}
  },[key,user.id,page])
  const current=view?.key===key?view:null
  return <Shell title="Ordinary account moderation" subtitle="Viewer and Commenter accounts only. No staff directory or role changes.">
    <Link href="/account" className="text-sm font-semibold underline">Your account</Link>
    <RoleHierarchy />
    <p className="mt-3 text-sm">Fresh native authenticator verification is required for each change. Existing access tokens may survive until expiry.</p>
    {!current&&<p role="status">Loading permitted accounts…</p>}
    {current?.error&&<Alert>Account moderation unavailable or not authorised.</Alert>}
    {current&&!current.error&&<div className="mt-4 space-y-3">
      {current.rows.map(u=>{const allowed=current.state.allowed_ids.includes(u.uid)&&u.uid!==user.id; const restriction=current.state.restrictions.find(x=>x.id===u.uid)
      return <article className="min-w-0 rounded-xl border border-black/10 p-3" key={u.uid}>
        <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-semibold break-words">{u.displayName}</p><p className="text-sm break-all">{u.email}</p><p className="text-xs">{roleName(u.role)}</p></div>
        {allowed&&<button type="button" className="min-h-11 rounded-full border px-4 text-sm" aria-label={'Manage '+u.displayName} aria-expanded={opened===u.uid} onClick={()=>setOpened(opened===u.uid?null:u.uid)}>{opened===u.uid?'Close':'Manage'}</button>}</div>
        {allowed&&opened===u.uid&&<AdminAccountControls key={user.id+u.uid} actor={user} actorRole="managing_director" target={u} mode="general" serverAuthorized restriction={restriction} onUpdated={()=>setReload(n=>n+1)} />}
      </article>})}
      <div className="flex justify-between"><button type="button" disabled={page===0} className="min-h-11 rounded-full border px-4 disabled:opacity-50" onClick={()=>setPage(n=>n-1)}>Previous</button><button type="button" disabled={!current.hasNext||page>=9999} className="min-h-11 rounded-full border px-4 disabled:opacity-50" onClick={()=>setPage(n=>n+1)}>Next</button></div>
    </div>}
  </Shell>
}
