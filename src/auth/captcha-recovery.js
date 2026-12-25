// Restrict the app-managed retry to documented transient conditions.
// Cloudflare's generic 300*/600* challenge failures can signal abuse; never
// automatically retry them. Do not persist, display or log raw provider codes.
// https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
export const MAX_AUTOMATIC_RETRIES = 1
export const AUTOMATIC_RETRY_DELAY_MS = 750
const configErrors = new Set(['110100','110110','110200','400020','400021','400070'])
export function captchaRecovery(code) {
  const value = typeof code === 'number' || typeof code === 'string' ? String(code) : ''
  if (!/^\d{6}$/u.test(value)) return {status:'error',retry:false}
  if (value==='110600' || value==='110620') return {status:'timeout',retry:true}
  if (value==='200500') return {status:'network',retry:true}
  if (value==='200100') return {status:'clock',retry:false}
  if (configErrors.has(value)) return {status:'configuration',retry:false}
  if (/^(300|600)\d{3}$/u.test(value)) return {status:'challenge',retry:false}
  return {status:'error',retry:false}
}
