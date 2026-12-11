import { useEffect, useState } from 'react'
import { authResult, authUrl, getAuthSettings, passkeysEnabled, supabase } from '../lib/supabase'
import { Alert, Button } from './ui'

export function SignInMethods() {
  const [providers, setProviders] = useState({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    getAuthSettings(controller.signal).then((settings) => setProviders(settings.external || {})).catch(() => {})
    return () => controller.abort()
  }, [])

  async function signIn(provider) {
    setError('')
    setBusy(provider)
    try {
      if (provider === 'passkey') authResult(await supabase.auth.signInWithPasskey())
      else authResult(await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: authUrl('/signin') } }))
    } catch {
      setError('Couldn’t complete sign-in. Try again or use your email and password.')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="mt-5 space-y-3">
      <Alert>{error}</Alert>
      {providers.google && <Button variant="secondary" busy={busy === 'google'} disabled={Boolean(busy)} onClick={() => signIn('google')}>Continue with Google</Button>}
      {providers.github && <Button variant="secondary" busy={busy === 'github'} disabled={Boolean(busy)} onClick={() => signIn('github')}>Continue with GitHub</Button>}
      {passkeysEnabled && <Button variant="secondary" busy={busy === 'passkey'} disabled={Boolean(busy)} onClick={() => signIn('passkey')}>Sign in with a passkey</Button>}
    </div>
  )
}

export function AddPasskey() {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  if (!passkeysEnabled) return null
  async function add() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      authResult(await supabase.auth.registerPasskey())
      setNotice('Passkey added.')
    } catch {
      setError('Couldn’t add your passkey on this device.')
    } finally {
      setBusy(false)
    }
  }
  return <div className="space-y-2">
    <Alert>{error}</Alert>
    <Alert kind="info">{notice}</Alert>
    <Button variant="secondary" busy={busy} onClick={add}>Add a passkey</Button>
  </div>
}
