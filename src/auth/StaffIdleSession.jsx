import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { supabase } from '../lib/supabase'
import { Alert, Button, Shell } from './ui'
import { readStaffIdlePreference, sessionActivityId, subscribeStaffIdlePreference, watchStaffIdle, writeStaffIdlePreference } from './staff-idle.js'

const serverPreference = () => false

function useStaffIdlePreference() {
  return useSyncExternalStore(subscribeStaffIdlePreference, readStaffIdlePreference, serverPreference)
}

export function StaffIdleSettings() {
  const enabled = useStaffIdlePreference()
  const [failed, setFailed] = useState(false)
  return (
    <section aria-labelledby="staff-idle-settings" className="space-y-3 rounded-2xl border border-black/10 bg-white/60 p-5">
      <h2 id="staff-idle-settings" className="text-lg font-bold">Browser auto sign-out</h2>
      <p className="text-sm">Optional on this browser. If you don’t interact with an open staff screen for 15 minutes, Arnite signs out this browser. Time away or asleep counts. Your other devices stay signed in.</p>
      <p className="text-sm">Save drafts before leaving a shared computer. This doesn’t change when API access tokens expire.</p>
      {failed && <Alert>Couldn’t save this browser setting. Browser storage may be unavailable.</Alert>}
      <Button variant="secondary" aria-pressed={enabled}
        onClick={() => setFailed(!writeStaffIdlePreference(!enabled))}>
        {enabled ? 'Turn off browser auto sign-out' : 'Turn on browser auto sign-out'}
      </Button>
    </section>
  )
}

// Keep the workspace mounted when the option is toggled while on the settings
// screen. Mounting a new wrapper would lose draft/MFA form state or focus.
export function StaffIdleGate({ children, userId, onExpired }) {
  const enabled = useStaffIdlePreference()
  const auth = supabase.auth
  const [view, setView] = useState(enabled ? 'checking' : 'active')
  const [signOutFailed, setSignOutFailed] = useState(false)
  const monitor = useRef(null)
  const retrySignOut = useRef(null)

  useEffect(() => {
    if (!enabled) return undefined
    let active = true
    let tracked = null
    let leaving = false
    let receivedSession = false
    let insecureUnavailable = false

    async function signOutMatchingSession(id) {
      if (leaving || !readStaffIdlePreference()) return
      leaving = true
      setSignOutFailed(false)
      const finish = async () => {
        const result = await auth.getSession()
        const session = result.data?.session
        if (result.error) throw result.error
        if (!session || !active || !readStaffIdlePreference()) return
        if (session.user?.id !== userId || sessionActivityId(session) !== id) {
          applySession(session)
          return
        }
        onExpired(true)
        // The SDK removes the local session first; refresh-token revocation is
        // best effort. Already issued access tokens can remain valid until exp.
        const signedOut = await auth.signOut({ scope: 'local' })
        if (signedOut.error) throw signedOut.error
      }
      try {
        if (navigator.locks?.request) await navigator.locks.request('arnite-staff-idle-signout', finish)
        else await finish()
      } catch {
        // A disappeared guard means the browser session already signed out.
        // If something instead failed before local logout, keep the UI hidden.
        if (active) setSignOutFailed(true)
      } finally {
        leaving = false
      }
    }

    function applySession(session) {
      if (!active) return
      receivedSession = true
      const id = session?.user?.id === userId ? sessionActivityId(session) : null
      if (id && id === tracked) return
      const hadTrackedSession = Boolean(tracked)
      monitor.current?.stop()
      monitor.current = null
      retrySignOut.current = null
      tracked = id
      if (!id) {
        insecureUnavailable = true
        // Don't redisplay protected content between a local SIGNED_OUT event
        // and AuthProvider rendering the signed-out route.
        if (!hadTrackedSession) {
          if (!leaving) setView('active')
        } else if (!leaving) setView('checking')
        return
      }
      insecureUnavailable = false
      retrySignOut.current = () => queueMicrotask(() => { if (active) void signOutMatchingSession(id) })
      monitor.current = watchStaffIdle(id, {
        onPhase: setView,
        onExpired: retrySignOut.current,
      })
    }

    const { data: { subscription } } = auth.onAuthStateChange((_event, session) => applySession(session))
    // Supabase emits INITIAL_SESSION. The fallback handles an SDK/provider error
    // without stranding the account behind a client-only feature.
    const fallback = setTimeout(() => {
      if (active && !receivedSession) { insecureUnavailable = true; setView('active') }
    }, 4_000)
    const onFocus = () => {
      if (active && insecureUnavailable) void auth.getSession().then(
        (result) => { if (!result.error) applySession(result.data.session) },
        () => {},
      )
    }
    window.addEventListener('focus', onFocus)
    return () => {
      active = false
      subscription.unsubscribe()
      clearTimeout(fallback)
      monitor.current?.stop()
      monitor.current = null
      retrySignOut.current = null
      window.removeEventListener('focus', onFocus)
    }
  }, [auth, enabled, onExpired, userId])

  // When the opt-in changes, leave existing children in the same React slot.
  if (enabled && view === 'checking') return <Shell title="Opening your staff workspace" />
  if (enabled && view === 'expired') return (
    <Shell title="Staff workspace locked" subtitle="This browser has been inactive for 15 minutes.">
      {signOutFailed ? <>
        <Alert>Couldn’t finish local sign-out. Your workspace stays hidden until you log in again.</Alert>
        <div className="mt-4"><Button onClick={() => retrySignOut.current?.()}>Try sign-out again</Button></div>
      </> : <p>Signing out this browser…</p>}
    </Shell>
  )
  return <>
    {enabled && view === 'warning' && <aside aria-label="Browser sign-out warning" className="sticky top-0 z-[60] bg-[#252421] px-4 py-3 text-sm text-white">
      <div className="mx-auto flex max-w-screen-lg flex-wrap items-center justify-between gap-3">
        <p role="status">This browser will sign out in less than a minute. Save your work or stay signed in.</p>
        <button type="button" className="min-h-11 rounded-full border border-white/40 px-4 font-semibold focus-visible:outline-2"
          onClick={(event) => monitor.current?.activity(event.nativeEvent)}>Stay signed in</button>
      </div>
    </aside>}
    {children}
  </>
}
