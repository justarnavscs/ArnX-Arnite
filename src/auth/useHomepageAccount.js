import { useEffect, useState } from 'react'

// Header presentation only. /account still verifies the session, profile and policies.
export function useHomepageAccount(enabled) {
  const [signedIn, setSignedIn] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const { origin, protocol, hostname } = window.location
    // Standalone Rust app opens authentication in the system browser, not this WebView.
    if (origin === 'https://tauri.localhost' || (protocol === 'tauri:' && hostname === 'localhost')) return

    let active = true
    let subscription
    // Keep the auth SDK out of SSR/home initial execution. INITIAL_SESSION and subsequent
    // account changes come from Supabase's existing browser client.
    void import('../lib/supabase').then(({ supabase }) => {
      if (!active || !supabase) return
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        if (active) setSignedIn(Boolean(session?.user?.id && !session.user.is_anonymous))
      })
      subscription = data.subscription
    }).catch(() => {
      // A missing auth configuration or blocked load must not break public browsing.
    })
    return () => {
      active = false
      subscription?.unsubscribe()
    }
  }, [enabled])
  return enabled && signedIn
}
