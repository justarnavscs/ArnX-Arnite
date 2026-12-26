import { useCallback, useEffect, useMemo, useState } from 'react'
import { authResult, exchangeCallback, supabase } from '../lib/supabase'
import { AuthContext } from './authContext'
import { ACCOUNT_POLICY_VERSION } from '../config/account-policy'
import { readOwnerEntry } from './owner-entry.js'
import { createIdentityReadGuard } from './identity-read-guard.mjs'

export default function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [callbackFailed, setCallbackFailed] = useState(false)

  useEffect(() => {
    let active = true
    const guard = createIdentityReadGuard()
    let timer

    async function load(user, quiet = false) {
      const ticket = guard.startRead(user?.id)
      if (!active || !ticket) return
      const apply = (next) => { if (active) setState(previous => active && guard.currentRead(ticket) ? next : previous) }
      if (quiet === false) apply({ status: 'loading' })
      try {
        const [profileResult, policyResult] = await Promise.all([
          supabase.from('arnite_profiles').select('display_name, role').eq('id', user.id).single(),
          supabase.from('arnite_account_acknowledgments').select('policy_version')
            .eq('user_id', user.id).eq('policy_version', ACCOUNT_POLICY_VERSION).maybeSingle(),
        ])
        const row = authResult(profileResult)
        const acknowledged = Boolean(authResult(policyResult))
        if (row.role === 'owner' && import.meta.env.VITE_ARNITE_OWNER_ENTRY_MFA_ENABLED === 'true') {
          const assurance = await readOwnerEntry(supabase, user.id)
          if (!guard.currentRead(ticket)) return
          if (assurance === 'challenge') { apply({ status: 'owner-entry', user, role: row.role }); return }
        }
        if (active) setState((previous) => active && guard.currentRead(ticket) ? ({
          status: 'ready', user, role: row.role, profile: { displayName: row.display_name },
          acknowledged: acknowledged || (previous.user?.id === user.id && previous.acknowledged) || false,
        }) : previous)
      } catch {
        apply({ status: 'error' })
      }
    }

    function schedule(user) {
      if (!active || !guard.activate(user?.id ?? null)) return
      clearTimeout(timer)
      // Invalidate all prior reads synchronously, before the next API request.
      // Never leave the previous account's profile visible during an identity change.
      setState({ status: user ? 'loading' : 'out' })
      if (user) timer = setTimeout(() => { if (active) void load(user) }, 0)
    }

    const pending = exchangeCallback()
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      schedule(session?.user)
    })
    pending.catch(() => {
      if (active) setCallbackFailed(true)
    })
    // Access checks are enforced in Postgres on each database request.
    const recheck = () => {
      // getSession itself is asynchronous, so capture the generation before it starts.
      const snapshot = guard.snapshot()
      if (!snapshot.identity) return
      void supabase.auth.getSession().then(({ data, error }) => {
        if (!active || !guard.sameIdentity(snapshot) || error) return
        const user = data?.session?.user
        if (!user) schedule(null)
        else if (user.id === snapshot.identity) void load(user, true)
      }).catch(() => {})
    }
    window.addEventListener('focus', recheck)
    const interval = setInterval(() => { if (!document.hidden) recheck() }, 30000)
    return () => {
      active = false
      clearTimeout(timer)
      clearInterval(interval)
      window.removeEventListener('focus', recheck)
      subscription.unsubscribe()
    }
  }, [attempt])

  const refresh = useCallback(() => setAttempt((value) => value + 1), [])
  const saveName = useCallback(async (displayName) => {
    const id = state.user?.id
    if (state.status !== 'ready') throw new Error('Session ended')
    const row = authResult(await supabase.from('arnite_profiles')
      .update({ display_name: displayName }).eq('id', id).select('display_name').single())
    setState((previous) => previous.status === 'ready' && previous.user.id === id
      ? { ...previous, profile: { displayName: row.display_name } }
      : previous)
  }, [state.status, state.user])

  const acknowledgePolicy = useCallback(async () => {
    const id = state.user?.id
    if (state.status !== 'ready' || !id) throw new Error('Session ended')
    // Explicit user ID is checked by RLS against the request's authenticated user.
    // A request from a stale tab cannot consent on a newly signed-in user's behalf.
    const { error } = await supabase.from('arnite_account_acknowledgments')
      .insert({ user_id: id, policy_version: ACCOUNT_POLICY_VERSION })
    if (error && error.code !== '23505') throw error
    setState((previous) => previous.status === 'ready' && previous.user.id === id
      ? { ...previous, acknowledged: true }
      : previous)
  }, [state.status, state.user])

  const value = useMemo(() => ({
    ...state, callbackFailed, refresh, saveName, acknowledgePolicy, logout: () => supabase.auth.signOut({ scope: 'local' }).then(authResult),
  }), [state, callbackFailed, refresh, saveName, acknowledgePolicy])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
