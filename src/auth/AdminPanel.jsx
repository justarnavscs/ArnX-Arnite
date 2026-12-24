import { useEffect, useMemo, useState } from 'react'
import Link from '../components/Link'
import AdminAccountControls from './AdminAccountControls'
import NotificationActivity from '../admin/NotificationActivity'
import { SecurityActivityList } from './SecurityActivity'
import { authResult, supabase } from '../lib/supabase'
import { useAuth } from './authContext'
import { Alert, Shell } from './ui'

async function fetchDirectory() {
  try {
    const rows = authResult(await supabase.from('arnite_profiles')
      .select('id, email, display_name, created_at, role').order('created_at', { ascending: false }).limit(200))
    const controls = await supabase.rpc('arnite_account_control_status').then(result => result.error ? null : result.data).catch(() => null)
    return {
      status: 'ready', controls,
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
  user: 'bg-black/5 text-[#68645e]',
}
const LABEL = { owner: 'Owner', admin: 'Admin', moderator: 'Moderator', commenter: 'Commenter', viewer: 'Viewer' }
const ASSIGNABLE = ['admin', 'moderator', 'commenter', 'viewer']

export default function AdminPanel() {
  const { user, role } = useAuth()
  const isOwner = role === 'owner'
  const isStaff = isOwner || role === 'admin'

  const [data, setData] = useState({ status: 'loading', users: [] })
  const [reload, setReload] = useState(0)
  const [search, setSearch] = useState('')
  const [busyUid, setBusyUid] = useState(null)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!isStaff) return undefined
    let alive = true
    fetchDirectory().then((next) => { if (alive) setData(next) })
    return () => { alive = false }
  }, [isStaff, reload])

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
    setBusyUid(uid)
    setMessage('')
    try {
      authResult(await supabase.rpc('arnite_set_role', { target: uid, new_role: newRole }))
      setReload((value) => value + 1)
    } catch (error) {
      setMessage(error?.code === 'PT429' ? 'Too many role changes. Wait a minute and try again.' : 'That role change was rejected. Refresh and check your permissions.')
    } finally {
      setBusyUid(null)
    }
  }

  const adminCount = data.users.filter((item) => item.role === 'admin').length

  return (
    <Shell wide title="Admin panel" subtitle={`Signed in as ${LABEL[role].toLowerCase()} · ${user.email}`}>
      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <Link href="/account" className="font-semibold text-[#806342] underline">Your account</Link>
        {isOwner && <Link href="/site-editor" className="font-semibold text-[#806342] underline">Visual site editor</Link>}
        {isOwner && <Link href="/push-editor" className="font-semibold text-[#806342] underline">Browser notification sender</Link>}
        {isOwner && <Link href="/newsletter-admin" className="font-semibold text-[#806342] underline">Email campaign sender</Link>}
        <Link href="/editor" className="font-semibold text-[#806342] underline">Blog editor</Link>
        <button type="button" onClick={() => setReload((n) => n + 1)} className="font-semibold text-[#806342] underline">Refresh</button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[['Recent profiles', data.users.length], ['Recent admins', adminCount], ['Your role', LABEL[role]]].map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-black/10 bg-white/60 p-5">
            <p className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">{label}</p>
            <p className="mt-2 text-2xl font-black">{value}</p>
          </div>
        ))}
      </div>

      {isOwner && <NotificationActivity key={reload} />}
      {isOwner && <SecurityActivityList userId={user.id} siteWide />}

      <h2 className="mt-12 text-xl font-black">Users</h2>
      <div className="mt-4 space-y-4">
        <Alert>{message}</Alert>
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
              <tr><th className="px-4 py-3">Name</th><th className="px-4 py-3">Email</th><th className="px-4 py-3">Joined</th><th className="px-4 py-3">Role</th><th className="px-4 py-3 text-right">Account controls</th></tr>
            </thead>
            <tbody>
              {data.status === 'loading' && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={5}>Loading…</td></tr>}
              {data.status === 'ready' && rows.length === 0 && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={5}>No users found.</td></tr>}
              {rows.map((u) => (
                <tr key={u.uid} className="border-b border-black/5 last:border-0">
                  <td className="px-4 py-3 font-semibold">{u.displayName}</td>
                  <td className="px-4 py-3 text-[#68645e]">{u.email}</td>
                  <td className="px-4 py-3 text-[#68645e]">{new Date(u.createdAt).toLocaleDateString('en-IN')}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-3 py-1 text-xs font-bold ${PILL[u.role] ?? PILL.user}`}>{LABEL[u.role]}</span></td>
                  <td className="px-4 py-3 text-right">
                    {data.controls?.enabled ? <AdminAccountControls key={u.uid + ':' + u.role} actor={user} actorRole={role}
                      isCreator={data.controls.creator===true} target={u} restriction={data.controls.restrictions?.find(row => row.id===u.uid)}
                      onUpdated={() => setReload(n => n + 1)} /> : u.uid !== user.id && u.role !== 'owner' && (isOwner || u.role !== 'admin') && (
                      <select aria-label={`Role for ${u.displayName}`} value={u.role} disabled={busyUid !== null}
                        className="rounded-lg border border-black/20 bg-white px-2 py-1"
                        onChange={(event) => {
                          const next = event.target.value
                          if (window.confirm(`Change ${u.displayName} to ${LABEL[next]}?`)) void setRole(u.uid, next)
                        }}>
                        {ASSIGNABLE.map((value) => <option key={value} value={value}>{LABEL[value]}</option>)}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.users.length >= 200 && <p className="text-xs text-[#68645e]">Showing the 200 most recent users.</p>}
      </div>
      {isOwner && (data.controls?.enabled===false || (data.controls?.enabled===true && data.controls?.creator===true)) && (
        <section aria-labelledby="external-security" className="mt-8 rounded-2xl border border-black/10 bg-white p-5">
          <p className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">External security</p>
          <h2 id="external-security" className="mt-1 text-lg font-black">IP blocking</h2>
          <p className="mt-2 max-w-prose text-sm leading-6">Block network addresses in Vercel Firewall, separately from user accounts. A shared IP may affect multiple people. Vercel independently verifies your access and applies the rule.</p>
          <a href="https://vercel.com/justarnavscs-projects/arnite/firewall/rules" target="_blank" rel="noopener noreferrer"
            className="mt-2 inline-flex min-h-11 items-center rounded-full border border-black/20 px-4 text-sm font-bold underline">
            Manage IP blocks in Vercel <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </section>
      )}
    </Shell>
  )
}
