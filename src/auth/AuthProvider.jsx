import { useCallback, useEffect, useMemo, useState } from 'react'
import { authResult, exchangeCallback, supabase } from '../lib/supabase'
import { AuthContext } from './authContext'
import { ACCOUNT_POLICY_VERSION } from '../config/account-policy'

export default function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [callbackFailed, setCallbackFailed] = useState(false)

  useEffect(() => {
    let active = true
    let request = 0
    let currentId
    let timer

    async function load(user, quiet = false) {
      const id = ++request
      const apply = (next) => { if (active && request === id) setState(next) }
      if (!user) return apply({ status: 'out' })
      if (quiet === false) apply({ status: 'loading' })
      try {
        const [profileResult, policyResult] = await Promise.all([
          supabase.from('arnite_profiles').select('display_name, role').eq('id', user.id).single(),
          supabase.from('arnite_account_acknowledgments').select('policy_version')
            .eq('user_id', user.id).eq('policy_version', ACCOUNT_POLICY_VERSION).maybeSingle(),
        ])
        const row = authResult(profileResult)
        const acknowledged = Boolean(authResult(policyResult))
        if (active && request === id) setState((previous) => ({
          status: 'ready', user, role: row.role, profile: { displayName: row.display_name },
          acknowledged: acknowledged || (previous.user?.id === user.id && previous.acknowledged) || false,
        }))
      } catch {
        apply({ status: 'error' })
      }
    }

    function schedule(user) {
      if (user?.id && currentId === user.id) return
      currentId = user?.id
      clearTimeout(timer)
      timer = setTimeout(() => { if (active) void load(user) }, 0)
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
      void supabase.auth.getSession().then(({ data }) => {
        if (active && data?.session?.user) void load(data.session.user, true)
      })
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
