import { useEffect, useState } from 'react'
import { authResult, getAuthSettings, passkeysEnabled, supabase } from '../lib/supabase'
import { LIVE_SIGN_IN_URL, providerReturnUrl, SOCIAL_PROVIDERS, validateProviderStart } from '../lib/provider-signin'
import { AuthCaptcha } from './AuthCaptcha'
import { useAuthCaptcha } from './useAuthCaptcha'
import { Alert, Button } from './ui'
import { clearPendingProvider, rememberSignInMethod, startPendingProvider } from '../lib/sign-in-history.js'

const PROVIDER_LABELS = { google: 'Google', github: 'GitHub' }

export function SignInMethods({ registration = false, consent = true }) {
  const captcha = useAuthCaptcha(!registration && passkeysEnabled)
  const [state, setState] = useState({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const embedded = window.top !== window.self || /; wv\)|\bWebView\b/iu.test(navigator.userAgent)
  const redirectTo = providerReturnUrl(window.location.origin, {
    localDevelopment: import.meta.env.DEV, secureContext: window.isSecureContext, embedded,
  })

  useEffect(() => {
    if (!redirectTo) return undefined
    let active = true
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), 8000)
    getAuthSettings(controller.signal).then((settings) => {
      if (active) setState({ status: 'ready', flags: settings?.external })
    }).catch(() => {
      if (active) setState({ status: 'error' })
    }).finally(() => clearTimeout(deadline))
    return () => {
      active = false
      clearTimeout(deadline)
      controller.abort()
    }
  }, [attempt, redirectTo])

  const available = (provider) => Boolean(redirectTo && state.status === 'ready' && state.flags?.[provider] === true)

  async function signIn(provider) {
    if (busy || !consent || (provider !== 'passkey' && !available(provider))) return
    setError('')
    setBusy(provider)
    try {
      if (provider === 'passkey') {
        const data = authResult(await captcha.protectedRequest((options) => supabase.auth.signInWithPasskey({ options })))
        rememberSignInMethod('passkey', data?.session)
      } else {
        // The SDK stores the verifier before returning. Validate the destination,
        // then navigate in this tab so PKCE can finish in the same browser.
        const result = authResult(await supabase.auth.signInWithOAuth({
          provider, options: { redirectTo, skipBrowserRedirect: true },
        }))
        const start = validateProviderStart(result?.url, {
          apiUrl: import.meta.env.VITE_SUPABASE_URL, provider, redirectTo,
        })
        if (!start) throw new Error('Provider redirect did not match the configured sign-in')
        startPendingProvider(provider)
        window.location.assign(start)
        return
      }
    } catch {
      if (provider !== 'passkey') clearPendingProvider()
      setError('Couldn’t start sign-in. Try again or use your email and password.')
    }
    setBusy('')
  }

  let status
  if (!redirectTo) status = <span>Social sign-in is available in a regular browser on <a className="font-semibold underline" href={LIVE_SIGN_IN_URL}>live Arnite</a>.</span>
  else if (state.status === 'loading') status = 'Checking other sign-in methods…'
  else if (state.status === 'error') status = 'Couldn’t check social sign-in. Email and password are still available.'
  else if (!SOCIAL_PROVIDERS.some(available)) status = 'Email and password are the available sign-in method.'
  else if (busy && busy !== 'passkey') status = `Opening ${PROVIDER_LABELS[busy]}…`
  else if (registration && !consent) status = 'Accept the account policies above to continue with a provider.'

  return (
    <div className="mt-5 space-y-3">
      <Alert>{error}</Alert>
      <p id="provider-sign-in-status" className="text-sm text-[#68645e]" aria-live="polite">{status}</p>
      {redirectTo && state.status === 'error' && (
        <button type="button" className="text-sm font-semibold text-[#806342] underline" onClick={() => {
          setState({ status: 'loading' })
          setAttempt((value) => value + 1)
        }}>Check social sign-in again</button>
      )}
      {SOCIAL_PROVIDERS.filter(available).map((provider) => (
        <Button key={provider} variant="secondary" busy={busy === provider}
          disabled={Boolean(busy) || !consent} aria-describedby="provider-sign-in-status"
          onClick={() => void signIn(provider)}>{registration ? 'Continue' : 'Sign in'} with {PROVIDER_LABELS[provider]}</Button>
      ))}
      {!registration && passkeysEnabled && <><AuthCaptcha enabled={captcha.enabled} status={captcha.status} containerRef={captcha.container} onReset={captcha.reset} busy={Boolean(busy)} /><Button variant="secondary" busy={busy === 'passkey'} disabled={Boolean(busy) || !captcha.ready} onClick={() => void signIn('passkey')}>Sign in with a passkey</Button></>}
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
