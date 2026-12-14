export function safePublicUrl(input, { allowRelative = true } = {}) {
  if (typeof input !== 'string') return ''
  const value = input.trim()
  if (!value || value.length > 2048 || value.includes('\\') ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return ''
  if (allowRelative && /^\/(?!\/)/u.test(value)) return value
  if (!/^https:\/\//iu.test(value)) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}
