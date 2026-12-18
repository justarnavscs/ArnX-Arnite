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

export async function readOwnerAuthenticator(auth, ownerId) {
  await readOwnerAssurance(auth, ownerId)
  const { data, error } = await auth.mfa.listFactors()
  if (error) throw error
  const level = await readOwnerAssurance(auth, ownerId)
  const verified = (data?.totp ?? []).filter(({ id, status, factor_type }) =>
    factorIdPattern.test(id) && status === 'verified' && factor_type === 'totp')
    .map(({ id, friendly_name }) => ({ id, label: typeof friendly_name === 'string' ? friendly_name.trim().slice(0, 48) : '' }))
  return { level, verified }
}

export function safeEnrollmentDisplay(data) {
  const raw = data?.totp?.qr_code
  if (typeof raw !== 'string' || !raw.startsWith(svgPrefix) || raw.length > 1_500_000 ||
    !factorIdPattern.test(data?.id) || data?.type !== 'totp') return null
  const svg = raw.slice(svgPrefix.length).replace(/^\s*<\?xml[^?]*\?>\s*/i, '').trim()
  if (!svg.startsWith('<svg') || !svg.endsWith('</svg>') || /<!DOCTYPE|<!ENTITY/i.test(svg)) return null
  const document = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const elements = Array.from(document.getElementsByTagName('*'))
  if (document.documentElement.localName !== 'svg' || elements.length > 16_000 ||
    elements.some((element) =>
      element.namespaceURI !== 'http://www.w3.org/2000/svg' || !allowedSvgElements.has(element.localName) ||
      Array.from(element.attributes).some(({ localName, value }) =>
        /^(?:on|href$|src$)/i.test(localName) || /url\s*\(/i.test(value) ||
        (localName === 'style' && !/^fill:(?:black|white);stroke:none;?$/.test(value))))) return null
  return {
    id: data.id,
    // An encoded, validated image only. Never insert SVG markup into the page DOM.
    qr: 'data:image/svg+xml,' + encodeURIComponent(svg),
    setupKey: /^[A-Z2-7]{16,128}={0,7}$/i.test(data.totp.secret) ? data.totp.secret : '',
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
    case 'arnite_mfa_session_changed':
      return 'We couldn’t confirm this account session. Log in again before changing authenticator settings.'
    default:
      return fallback
  }
}
