// Adapter contract rehearsal only. The official google-auth-library is not
// a locked dependency yet. Never import this from the live callback.
// Google documents OAuth2Client.verifyIdToken({idToken, audience}) as the
// production validation path. The adapter receives a fake SDK only in tests.
const deny = () => { throw new Error('Drive authorization denied') }
const ACCOUNT = 'arnitestorage@gmail.com'
export function createSyntheticGoogleVerifier({mode, client, clientId, key, now}) {
  if(mode !== 'synthetic' || !Buffer.isBuffer(key) || key.length !== 32 ||
    typeof clientId !== 'string' || !clientId.endsWith('.apps.googleusercontent.com') ||
    typeof client?.verifyIdToken !== 'function' || typeof now !== 'function') deny()
  return async function verify(idToken, expectedNonce) {
    try {
      if(typeof idToken !== 'string' || idToken.length > 16384 ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(idToken) ||
        typeof expectedNonce !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(expectedNonce)) deny()
      const ticket = await client.verifyIdToken({idToken, audience: clientId})
      const p = ticket?.getPayload()
      const t = Math.floor(now() / 1000)
      if(!p || !['accounts.google.com','https://accounts.google.com'].includes(p.iss) ||
        p.aud !== clientId || (p.azp !== undefined && p.azp !== clientId) ||
        !Number.isInteger(p.exp) || p.exp <= t ||
        !Number.isInteger(p.iat) || p.iat > t + 30 || p.iat < t - 300 ||
        p.exp <= p.iat || p.nonce !== expectedNonce ||
        p.email !== ACCOUNT || p.email_verified !== true ||
        typeof p.sub !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(p.sub)) deny()
      return {iss:p.iss,aud:p.aud,iat:p.iat,exp:p.exp,nonce:p.nonce,email:p.email,email_verified:true,sub:p.sub}
    } catch { deny() }
  }
}
