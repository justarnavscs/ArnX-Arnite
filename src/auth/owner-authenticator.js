const factorIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const svgPrefix = 'data:image/svg+xml;utf-8,'
const allowedSvgElements = new Set(['svg', 'g', 'rect', 'path', 'title', 'desc', 'circle', 'ellipse', 'line', 'polygon', 'polyline'])
const enrollmentError = (code) => Object.assign(new Error('Authenticator operation unavailable'), { code })

export async function readOwnerAssurance(auth, ownerId) {
  // Supabase resolves and verifies JWT claims (or validates them via Auth for
  // symmetric keys). Use real signed AAL, never a boolean kept by the UI.
  const { data, error } = await auth.getClaims()
  if (error) throw error
  const credentials = data?.claims
  if (!ownerId || credentials?.sub !== ownerId || credentials.role !== 'authenticated' ||
    !['aal1', 'aal2'].includes(credentials.aal)) {
    throw enrollmentError('arnite_mfa_session_changed')
  }
  return credentials.aal
}

// Verify the identity against Auth, not a cached profile role or browser claim.
export async function readVerifiedAuthenticatorSession(auth, userId) {
  await readOwnerAssurance(auth, userId)
  const { data, error } = await auth.getUser()
  if (error) throw error
  const user = data?.user
  if (user?.id !== userId || user.is_anonymous || !user.email ||
    typeof user.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(user.email_confirmed_at))) {
    throw enrollmentError('arnite_mfa_verified_account_required')
  }
  return readOwnerAssurance(auth, userId)
}

export async function readOwnerAuthenticator(auth, ownerId) {
  await readVerifiedAuthenticatorSession(auth, ownerId)
  const { data, error } = await auth.mfa.listFactors()
  if (error) throw error
  const level = await readVerifiedAuthenticatorSession(auth, ownerId)
  const verified = (data?.totp ?? []).filter(({ id, status, factor_type }) =>
    factorIdPattern.test(id) && status === 'verified' && factor_type === 'totp')
    .map(({ id, friendly_name }) => ({ id, label: typeof friendly_name === 'string' ? friendly_name.trim().slice(0, 48) : '' }))
  return { level, verified }
}

function safeAuthenticatorQr(raw) {
  if (typeof raw !== 'string' || !raw.startsWith(svgPrefix) || raw.length > 1_500_000) return null
  try {
    // Native GoTrue/SVGo starts with an XML declaration and a generator comment.
    // Parse the XML document rather than assuming the SVG root is the first text.
    const payload = raw.slice(svgPrefix.length).trim()
    const markup = /^%3c/i.test(payload) ? decodeURIComponent(payload) : payload
    if (/<!\s*(?:DOCTYPE|ENTITY)\b|<\?(?!xml\s)/i.test(markup)) return null
    const svgDoc = new DOMParser().parseFromString(markup, 'image/svg+xml')
    const root = svgDoc.documentElement
    const elements = Array.from(svgDoc.getElementsByTagName('*'))
    if (svgDoc.doctype || root.localName !== 'svg' || elements.length > 16_000 ||
      elements.some((element) =>
        element.namespaceURI !== 'http://www.w3.org/2000/svg' || !allowedSvgElements.has(element.localName) ||
        Array.from(element.attributes).some(({ localName, value }) =>
          /^(?:on|href$|src$)/i.test(localName) || /url\s*\(/i.test(value) ||
          (localName === 'style' && !/^fill:(?:black|white);stroke:none;?$/.test(value))))) return null
    // Retain only the validated root as an encoded image. Never put SVG markup
    // in the DOM as HTML or fetch a QR from a third party.
    return 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(root))
  } catch {
    return null
  }
}

export function safeEnrollmentDisplay(data) {
  if (typeof data?.id !== 'string' || !factorIdPattern.test(data.id) || data?.type !== 'totp') return null
  const secret = data.totp?.secret
  const setupKey = typeof secret === 'string' && /^[A-Z2-7]{16,128}={0,7}$/i.test(secret) ? secret : ''
  const qr = safeAuthenticatorQr(data.totp?.qr_code)
  // An authenticated enrollment with a valid setup key can proceed even if
  // the provider's optional QR format is missing or unsupported.
  return qr || setupKey ? { id: data.id, qr, setupKey } : null
}

export async function confirmAuthenticatorEnrollmentSession(auth, ownerId) {
  try {
    await readOwnerAssurance(auth, ownerId)
  } catch {
    // Do not reveal or use enrollment material after a session change or an
    // unverifiable session. Do not return the SDK's raw error in the UI.
    throw enrollmentError('arnite_mfa_enrollment_session_changed')
  }
}

export function ownerAuthenticatorMessage(error, fallback) {
  const code = error?.code
  if (error?.status === 429 || code === 'over_request_rate_limit') return 'Too many attempts. Wait a minute, then try again.'
  switch (code) {
    case 'mfa_totp_enroll_not_enabled':
      return 'Setting up authenticator apps isn’t available on Arnite right now. You can still use your account.'
    case 'mfa_totp_verify_not_enabled':
      return 'Authenticator app verification isn’t available on Arnite right now. Your regular login still works.'
    case 'mfa_verification_failed':
    case 'mfa_challenge_expired':
      return 'That code wasn’t accepted. Enter the newest six-digit code from your authenticator app.'
    case 'mfa_ip_address_mismatch':
      return 'Your network changed during setup. Start again and stay on the same network until you verify.'
    case 'mfa_factor_not_found':
      return 'This authenticator setup is no longer available. Close this panel and reopen it to refresh.'
    case 'too_many_enrolled_mfa_factors':
      return 'Arnite has reached the authenticator limit for this account. No existing factor was changed.'
    case 'arnite_mfa_verified_account_required':
      return 'Verify your account email before managing authenticator apps. Your regular account access is unchanged.'
    case 'arnite_mfa_session_changed':
      return 'We couldn’t confirm this account session. Log in again before changing authenticator settings.'
    case 'arnite_mfa_enrollment_session_changed':
      return 'We couldn’t confirm the same signed-in account after setup. Log in again before starting another authenticator setup.'
    case 'arnite_mfa_setup_details_unavailable':
      return 'Setup started, but Arnite couldn’t get a usable QR code or setup key. No authenticator was verified. Close this panel and try again in a regular browser.'
    default:
      return fallback
  }
}
