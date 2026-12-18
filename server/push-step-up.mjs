// Only accept these fields from auth.getClaims(token), which verifies the
// project-signed JWT, not a decode or data supplied by the caller.
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu

export function signedPushStepUp(claims, actor) {
  if (!claims || claims.sub !== actor || claims.role !== 'authenticated' ||
      claims.aud !== 'authenticated' || claims.aal !== 'aal2' ||
      claims.is_anonymous === true || claims.client_id != null ||
      typeof claims.session_id !== 'string' || !uuid.test(claims.session_id) ||
      !Array.isArray(claims.amr)) return null
  let newest = 0
  for (const entry of claims.amr) {
    if (entry?.method === 'totp' && Number.isSafeInteger(entry.timestamp) &&
        entry.timestamp > newest && entry.timestamp <= 4_102_444_800) newest = entry.timestamp
  }
  return newest ? { session_ref: claims.session_id, verified_at_seconds: newest } : null
}
