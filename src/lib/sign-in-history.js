export const SIGN_IN_METHOD_LABELS = Object.freeze({
  email: 'Email and password',
  google: 'Google',
  github: 'GitHub',
  passkey: 'Passkey',
})

const LAST_USED_KEY = 'arnite.last-sign-in.v1'
const PENDING_KEY = 'arnite.pending-social-sign-in.v1'
const PENDING_MAX_AGE = 15 * 60 * 1000
const isSocial = (method) => method === 'github' || method === 'google'
const isMethod = (method) => Object.hasOwn(SIGN_IN_METHOD_LABELS, method)

export function readLastSignInMethod() {
  try {
    const method = window.localStorage.getItem(LAST_USED_KEY)
    return isMethod(method) ? method : null
  } catch {
    return null
  }
}

export function rememberSignInMethod(method, session) {
  if (!session?.user?.id || !isMethod(method)) return
  try {
    // This optional UI hint stores only a method label, never an email, user ID, or token.
    window.localStorage.setItem(LAST_USED_KEY, method)
  } catch {
    // Storage may be unavailable in private/embedded browsers; auth must still work.
  }
}

export function startPendingProvider(provider) {
  if (!isSocial(provider)) return
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ provider, at: Date.now() }))
  } catch {
    // Omit the hint rather than blocking provider sign-in.
  }
}

export function clearPendingProvider() {
  try {
    window.sessionStorage.removeItem(PENDING_KEY)
  } catch {
    // No persisted marker is required for authentication.
  }
}

export function takePendingProvider() {
  try {
    const value = window.sessionStorage.getItem(PENDING_KEY)
    clearPendingProvider()
    const pending = JSON.parse(value)
    const age = Date.now() - pending?.at
    return isSocial(pending?.provider) && age >= 0 && age <= PENDING_MAX_AGE ? pending.provider : null
  } catch {
    return null
  }
}

export function finishSignInCallback(data, pendingProvider, { emailVerification = false } = {}) {
  const session = data?.session
  if (!session?.user?.id || data.redirectType === 'recovery') return
  if (session.provider_token) {
    // Only label a completed OAuth exchange. Require the authenticated account's
    // identities to include the same provider; never use the marker to grant access.
    if (isSocial(pendingProvider) && session.user.identities?.some(({ provider }) => provider === pendingProvider)) {
      rememberSignInMethod(pendingProvider, session)
    }
  } else if (emailVerification || session.user.app_metadata?.provider === 'email') {
    rememberSignInMethod('email', session)
  }
}
