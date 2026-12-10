import { useCallback, useEffect, useMemo, useState } from 'react'
import { onAuthStateChanged, signOut } from 'firebase/auth'
import { doc, onSnapshot, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore'
import { auth, db, OWNER_UID } from '../lib/firebase'
import { AuthContext } from './authContext'

const cleanName = (name, email) =>
  String(name || '').trim().slice(0, 60) || String(email || '').split('@')[0].slice(0, 60) || 'User'

function ensureProfile(user) {
  const ref = doc(db, 'users', user.uid)
  return runTransaction(db, async (transaction) => {
    const existing = await transaction.get(ref)
    if (existing.exists()) return existing.data()
    const profile = {
      email: user.email,
      displayName: cleanName(user.displayName, user.email),
      createdAt: serverTimestamp(),
    }
    transaction.set(ref, profile)
    return profile
  })
}

export default function AuthProvider({ children }) {
  const [session, setSession] = useState({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let currentRequest = 0
    let stopRole = () => {}

    async function load(user) {
      const request = ++currentRequest
      stopRole()
      const apply = (next) => {
        if (request !== currentRequest) return
        setSession((previous) => ({
          ...next,
          user,
          profile: next.status === 'ready' && previous.user === user && previous.status === 'ready'
            ? previous.profile
            : next.profile,
        }))
      }

      if (!user) return apply({ status: 'out' })
      if (!user.emailVerified) return apply({ status: 'unverified' })
      apply({ status: 'loading' })
      try {
        const profile = await ensureProfile(user)
        if (request !== currentRequest) return
        const status = 'ready'
        if (user.uid === OWNER_UID) return apply({ status, profile, role: 'owner' })
        stopRole = onSnapshot(doc(db, 'roles', user.uid), { includeMetadataChanges: true }, (snapshot) => {
          if (snapshot.metadata.fromCache) return
          apply({ status, profile, role: snapshot.data()?.role === 'admin' ? 'admin' : 'user' })
        }, () => apply({ status: 'error' }))
      } catch {
        apply({ status: 'error' })
      }
    }

    const stopAuth = onAuthStateChanged(auth, load, () => setSession({ status: 'error' }))
    return () => {
      currentRequest++
      stopAuth()
      stopRole()
    }
  }, [attempt])

  const refresh = useCallback(async () => {
    const user = auth.currentUser
    if (!user) return false
    await user.reload()
    if (auth.currentUser !== user || !user.emailVerified) return false
    await user.getIdToken(true)
    setAttempt((value) => value + 1)
    return true
  }, [])

  const saveName = useCallback(async (displayName) => {
    const { user } = session
    if (session.status !== 'ready' || auth.currentUser !== user) throw new Error('Session ended')
    await updateDoc(doc(db, 'users', user.uid), { displayName })
    setSession((previous) => previous.status === 'ready' && previous.user === user
      ? { ...previous, profile: { ...previous.profile, displayName } }
      : previous)
  }, [session])

  const value = useMemo(
    () => ({ ...session, refresh, saveName, logout: () => signOut(auth) }),
    [session, refresh, saveName],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
