import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { onAuthStateChanged, signOut } from 'firebase/auth'
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore'
import { auth, db, OWNER_UID } from '../lib/firebase'
import { AuthContext } from './authContext'

// status: loading | out | unverified | ready | error
// role:   owner | admin | user   (UI hint only; Firestore rules enforce access)

const cleanName = (name, email) =>
  String(name || '').trim().slice(0, 60) || String(email || '').split('@')[0].slice(0, 60) || 'User'

async function ensureProfile(user) {
  const ref = doc(db, 'users', user.uid)
  const snap = await getDoc(ref)
  if (snap.exists()) return
  await setDoc(ref, {
    email: user.email,
    displayName: cleanName(user.displayName, user.email),
    createdAt: serverTimestamp(),
  })
}

async function fetchRole(uid) {
  if (OWNER_UID && uid === OWNER_UID) return 'owner'
  const snap = await getDoc(doc(db, 'roles', uid))
  return snap.exists() && snap.data().role === 'admin' ? 'admin' : 'user'
}

export default function AuthProvider({ children }) {
  const [session, setSession] = useState({ status: 'loading', user: null, role: null })
  const latest = useRef(0)

  const load = useCallback(async (user) => {
    const ticket = ++latest.current
    const apply = (next) => { if (ticket === latest.current) setSession(next) }

    if (!user) return apply({ status: 'out', user: null, role: null })
    if (!user.emailVerified) return apply({ status: 'unverified', user, role: null })
    try {
      await ensureProfile(user)
      apply({ status: 'ready', user, role: await fetchRole(user.uid) })
    } catch {
      apply({ status: 'error', user, role: null })
    }
  }, [])

  useEffect(() => onAuthStateChanged(auth, load), [load])

  // After the user clicks the link in their email, pull a fresh token so
  // email_verified is true for Firestore rules too.
  const refresh = useCallback(async () => {
    const user = auth.currentUser
    if (!user) return
    await user.reload()
    await user.getIdToken(true)
    await load(auth.currentUser)
  }, [load])

  const value = useMemo(
    () => ({ ...session, refresh, logout: () => signOut(auth) }),
    [session, refresh],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
