import { useEffect, useMemo, useState } from 'react'
import { collection, deleteDoc, doc, getDocs, limit, orderBy, query, serverTimestamp, setDoc } from 'firebase/firestore'
import Link from '../components/Link'
import { db, OWNER_UID } from '../lib/firebase'
import { useAuth } from './authContext'
import { Alert, Shell } from './ui'

async function fetchDirectory() {
  try {
    const [users, roles] = await Promise.all([
      getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200))),
      getDocs(collection(db, 'roles')),
    ])
    return {
      status: 'ready',
      users: users.docs.map((d) => ({ uid: d.id, ...d.data() })),
      admins: Object.fromEntries(roles.docs.filter((d) => d.data().role === 'admin').map((d) => [d.id, true])),
    }
  } catch {
    return { status: 'error', users: [], admins: {} }
  }
}

const PILL = {
  owner: 'bg-[#252421] text-white',
  admin: 'bg-[#e7dac8] text-[#806342]',
  user: 'bg-black/5 text-[#68645e]',
}
const LABEL = { owner: 'Owner', admin: 'Admin', user: 'Member' }

export default function AdminPanel() {
  const { user, role } = useAuth()
  const isOwner = role === 'owner'
  const isStaff = isOwner || role === 'admin'

  const [data, setData] = useState({ status: 'loading', users: [], admins: {} })
  const [reload, setReload] = useState(0)
  const [search, setSearch] = useState('')
  const [confirming, setConfirming] = useState(null)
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
      .map((u) => ({ ...u, role: u.uid === OWNER_UID ? 'owner' : data.admins[u.uid] ? 'admin' : 'user' }))
      .filter((u) => !needle || `${u.displayName} ${u.email}`.toLowerCase().includes(needle))
  }, [data, search])

  if (!isStaff) {
    return (
      <Shell title="Not authorised" subtitle="This area is only available to the site owner and admins.">
        <Link href="/account" className="text-sm font-semibold text-[#806342] underline">Back to your account</Link>
      </Shell>
    )
  }

  async function setAdmin(uid, makeAdmin) {
    setBusyUid(uid)
    setMessage('')
    try {
      if (makeAdmin) await setDoc(doc(db, 'roles', uid), { role: 'admin', grantedBy: user.uid, grantedAt: serverTimestamp() })
      else await deleteDoc(doc(db, 'roles', uid))
      setData((current) => {
        const admins = { ...current.admins }
        if (makeAdmin) admins[uid] = true
        else delete admins[uid]
        return { ...current, admins }
      })
    } catch {
      setMessage('That change was rejected. Only the owner can manage admins.')
    } finally {
      setBusyUid(null)
      setConfirming(null)
    }
  }

  const adminCount = Object.keys(data.admins).length

  return (
    <Shell wide title="Admin panel" subtitle={`Signed in as ${LABEL[role].toLowerCase()} · ${user.email}`}>
      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        <Link href="/account" className="font-semibold text-[#806342] underline">Your account</Link>
        <span className="text-black/20">|</span>
        <button type="button" onClick={() => setReload((n) => n + 1)} className="font-semibold text-[#806342] underline">Refresh</button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[['Recent profiles', data.users.length], ['Admins', adminCount], ['Your role', LABEL[role]]].map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-black/10 bg-white/60 p-5">
            <p className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">{label}</p>
            <p className="mt-2 text-2xl font-black">{value}</p>
          </div>
        ))}
      </div>

      <h2 className="mt-12 text-xl font-black">Users</h2>
      <div className="mt-4 space-y-4">
        <Alert>{message}</Alert>
        {data.status === 'error' && <Alert>Couldn’t load users. Check that the Firestore rules are published.</Alert>}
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
              <tr><th className="px-4 py-3">Name</th><th className="px-4 py-3">Email</th><th className="px-4 py-3">Joined</th><th className="px-4 py-3">Role</th>{isOwner && <th className="px-4 py-3 text-right">Actions</th>}</tr>
            </thead>
            <tbody>
              {data.status === 'loading' && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={isOwner ? 5 : 4}>Loading…</td></tr>}
              {data.status === 'ready' && rows.length === 0 && <tr><td className="px-4 py-6 text-[#68645e]" colSpan={isOwner ? 5 : 4}>No users found.</td></tr>}
              {rows.map((u) => (
                <tr key={u.uid} className="border-b border-black/5 last:border-0">
                  <td className="px-4 py-3 font-semibold">{u.displayName}</td>
                  <td className="px-4 py-3 text-[#68645e]">{u.email}</td>
                  <td className="px-4 py-3 text-[#68645e]">{u.createdAt?.toDate?.().toLocaleDateString('en-IN') ?? '—'}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-3 py-1 text-xs font-bold ${PILL[u.role]}`}>{LABEL[u.role]}</span></td>
                  {isOwner && (
                    <td className="px-4 py-3 text-right">
                      {u.role === 'owner' ? <span className="text-xs text-[#a49b8e]">—</span> : confirming === u.uid ? (
                        <span className="inline-flex gap-2">
                          <button type="button" disabled={busyUid !== null} onClick={() => setAdmin(u.uid, u.role !== 'admin')} className="rounded-full bg-[#252421] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#98764e] disabled:opacity-60">Confirm</button>
                          <button type="button" onClick={() => setConfirming(null)} className="rounded-full border border-black/20 px-3 py-1.5 text-xs font-bold">Cancel</button>
                        </span>
                      ) : (
                        <button type="button" disabled={busyUid !== null} onClick={() => setConfirming(u.uid)} className="rounded-full border border-black/20 px-3 py-1.5 text-xs font-bold hover:border-[#98764e] hover:text-[#806342]">
                          {u.role === 'admin' ? 'Remove admin' : 'Make admin'}
                        </button>
                      )}
                    </td>
                  )}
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
