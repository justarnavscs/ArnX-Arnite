import { useEffect, useMemo, useState } from 'react'
import Link from '../components/Link'
import AdminAccountControls from './AdminAccountControls'
import NotificationActivity from '../admin/NotificationActivity'
import { SecurityActivityList } from './SecurityActivity'
import { authResult, supabase } from '../lib/supabase'
import { useAuth } from './authContext'
import { assignableRoles, roleName, roleSummary } from './roles'
import { Alert, Shell } from './ui'

async function fetchDirectory() {
  try {
    const rows = authResult(await supabase.from('arnite_profiles')
      .select('id, email, display_name, created_at, role').order('created_at', { ascending: false }).limit(200))
    return {
      status: 'ready',
      users: rows.map((row) => ({
        uid: row.id, email: row.email, displayName: row.display_name, createdAt: row.created_at, role: row.role,
      })),
    }
  } catch {
    return { status: 'error', users: [] }
  }
}

const PILL = {
  owner: 'bg-[#252421] text-white',
  admin: 'bg-[#e7dac8] text-[#806342]',
  writer: 'bg-[#e8efe7] text-[#3b593b]',
  moderator: 'bg-[#e8efef] text-[#3b5353]',
  user: 'bg-black/5 text-[#68645e]',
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
          {ready ? 'Latest loaded directory' : data.status === 'error' ? 'Directory unavailable' : 'Loading directory…'}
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
  const isOwner = role === 'owner'
  const isStaff = isOwner || role === 'admin'

  const [data, setData] = useState({ status: 'loading', users: [] })
  const [reload, setReload] = useState(0)
  const [controls, setControls] = useState(null)
  const [search, setSearch] = useState('')
  const [busyUid, setBusyUid] = useState(null)
  const [message, setMessage] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    if (!isStaff) return undefined
    let alive = true
    fetchDirectory().then((next) => { if (alive) setData(next) })
    return () => { alive = false }
  }, [isStaff, reload])

  useEffect(() => {
    if (!isStaff || !user?.id) return undefined
    let alive = true
    async function checkControls() {
      try {
        const state = authResult(await supabase.rpc('arnite_account_control_status'))
        if (alive) setControls({ actor: user.id, value: state?.enabled === true && Array.isArray(state.restrictions) ? state : null })
      } catch {
        if (alive) setControls({ actor: user.id, value: null })
      }
    }
    void checkControls()
    return () => { alive = false }
  }, [isStaff, user?.id, reload])
  const activeControls = controls?.actor === user?.id ? controls?.value : null

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return data.users
      .filter((u) => !needle || `${u.displayName} ${u.email}`.toLowerCase().includes(needle))
  }, [data, search])

  if (!isStaff) {
    return (
      <Shell title="Not authorised" subtitle="This area is only available to the site owner and admins.">
        <Link href="/account" className="text-sm font-semibold text-[#806342] underline">Back to your account</Link>
      </Shell>
    )
  }

  async function setRole(uid, newRole) {
    if (!isStaff || uid === user.id || !assignableRoles.includes(newRole) || (!isOwner && newRole === 'writer')) return
    setBusyUid(uid)
    setMessage('')
    setSuccess('')
    try {
      authResult(await supabase.rpc('arnite_set_role', { target: uid, new_role: newRole }))
      setSuccess(`Role updated to ${roleName(newRole)}.`)
      setReload((value) => value + 1)
    } catch (error) {
      setMessage(error?.code === 'PT429' ? 'Too many role changes. Wait a minute and try again.' : 'That role change was rejected. Refresh and check your permissions.')
    } finally {
      setBusyUid(null)
    }
  }

  return (
    <Shell wide title="Admin panel" subtitle={`Signed in as ${roleName(role).toLowerCase()} · ${user.email}`}>
      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <Link href="/account" className="font-semibold text-[#806342] underline">Your account</Link>
        {isOwner && <Link href="/site-editor" className="font-semibold text-[#806342] underline">Visual site editor</Link>}
        {isOwner && <Link href="/push-editor" className="font-semibold text-[#806342] underline">Browser notification sender</Link>}
        {isOwner && <Link href="/newsletter-admin" className="font-semibold text-[#806342] underline">Email campaign sender</Link>}
        <Link href="/editor" className="font-semibold text-[#806342] underline">Blog editor</Link>
        <button type="button" onClick={() => setReload((n) => n + 1)} className="font-semibold text-[#806342] underline">Refresh</button>
      </div>

      <AdminOverview data={data} role={role} />

      {isOwner && <NotificationActivity key={reload} />}
      {isOwner && <SecurityActivityList userId={user.id} siteWide />}

      {isOwner && (
        <section aria-labelledby="network-blocks" className="mt-8 rounded-2xl border border-black/10 bg-white p-5">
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
        </section>
      )}

      <h2 className="mt-12 text-xl font-black">Users</h2>
      <p className="mt-2 text-sm text-[#68645e]">Only the owner can grant or revoke Writer. The owner account is locked.</p>
      <details className="mt-4 max-w-2xl rounded-2xl border border-black/10 bg-white/60 p-4 text-sm">
        <summary className="cursor-pointer font-semibold">What each role can do</summary>
        <dl className="mt-3 space-y-2">
          {['owner', ...assignableRoles].map((value) => <div key={value}>
            <dt className="font-bold">{roleName(value)}</dt><dd className="text-[#68645e]">{roleSummary(value)}</dd>
          </div>)}
        </dl>
      </details>
      <div className="mt-4 space-y-4">
        <Alert>{message}</Alert>
        {success && <Alert kind="info">{success}</Alert>}
        {data.status === 'error' && <Alert>Couldn’t load users. Refresh to try again.</Alert>}
        <input
          type="search"
          aria-label="Search users"
          placeholder="Search by name or email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-xl border border-black/15 bg-white px-4 py-3 text-sm outline-none focus:border-[#98764e] focus:ring-2 focus:ring-[#b89b72]/30 sm:max-w-sm"
        />
        <div className="overflow-x-auto rounded-2xl border border-black/10 bg-white/60">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-black/10 text-xs uppercase tracking-[.12em] text-[#806342]">
              <tr><th className="px-4 py-3">Name</th><th className="px-4 py-3">Email</th><th className="px-4 py-3">Joined</th><th className="px-4 py-3">Role</th><th className="px-4 py-3 text-right">Change role</th>{activeControls && <th className="px-4 py-3">Account actions</th>}</tr>
            </thead>
            <tbody>
              {data.status === 'loading' && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={activeControls ? 6 : 5}>Loading…</td></tr>}
              {data.status === 'ready' && rows.length === 0 && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={activeControls ? 6 : 5}>No users found.</td></tr>}
              {rows.map((u) => (
                <tr key={u.uid} className="border-b border-black/5 last:border-0">
                  <td className="px-4 py-3 font-semibold">{u.displayName}</td>
                  <td className="px-4 py-3 text-[#68645e]">{u.email}</td>
                  <td className="px-4 py-3 text-[#68645e]">{new Date(u.createdAt).toLocaleDateString('en-IN')}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-3 py-1 text-xs font-bold ${Object.hasOwn(PILL, u.role) ? PILL[u.role] : PILL.user}`}>{roleName(u.role)}</span></td>
                  <td className="px-4 py-3 text-right">
                    {u.uid !== user.id && u.role !== 'owner' && assignableRoles.includes(u.role) && (isOwner || !['admin', 'writer'].includes(u.role)) && (
                      <select aria-label={`Role for ${u.displayName}`} value={u.role} disabled={busyUid !== null}
                        className="rounded-lg border border-black/20 bg-white px-2 py-1"
                        onChange={(event) => {
                          const next = event.target.value
                          if (window.confirm(`Change ${u.displayName} to ${roleName(next)}?\n\n${roleSummary(next)}`)) void setRole(u.uid, next)
                        }}>
                        {assignableRoles.filter((value) => isOwner || value !== 'writer').map((value) => <option key={value} value={value}>{roleName(value)}</option>)}
                      </select>
                    )}
                  </td>
                  {activeControls && <td className="px-4 py-3 align-top">
                    <AdminAccountControls key={user.id + u.uid} actor={user} actorRole={role} target={u}
                      restriction={activeControls.restrictions.find(item => item.id === u.uid)} onUpdated={() => setReload(n => n + 1)} />
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.users.length >= 200 && <p className="text-xs text-[#68645e]">Showing the 200 most recent users.</p>}
      </div>
    </Shell>
  )
}
