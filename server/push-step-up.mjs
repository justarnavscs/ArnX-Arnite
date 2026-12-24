// Consume only claims returned by Auth.getClaims(token), never decoded or client-supplied JSON.
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu

export function signedPushIdentity(claims, actor) {
  if (!claims || claims.sub !== actor || claims.role !== 'authenticated' ||
      claims.aud !== 'authenticated' || claims.is_anonymous === true || claims.client_id != null ||
      typeof claims.session_id !== 'string' || !uuid.test(claims.session_id)) return null
  return { session_ref: claims.session_id }
}

export function signedPushStepUp(claims, actor) {
  const identity = signedPushIdentity(claims, actor)
  if (!identity || claims.aal !== 'aal2' || !Array.isArray(claims.amr)) return null
  let newest = 0
  for (const entry of claims.amr) {
    if (entry?.method === 'totp' && Number.isSafeInteger(entry.timestamp) &&
        entry.timestamp > newest && entry.timestamp <= 4_102_444_800) newest = entry.timestamp
  }
  return newest ? { ...identity, verified_at_seconds: newest } : null
}
