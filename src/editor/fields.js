import { homeFields } from './default-fields'
export { homeFields }

export const limits = { text: 1000, url: 2048, image: 2048 }

export function validateField(kind, input) {
  if (typeof input !== 'string') return null
  const value = input.trim()
  if (!value || value.length > limits[kind] || Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return null
  if (kind === 'text') return value
  if (/^\/(?!\/)/u.test(value) && !value.includes('\\')) return value
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return null
  }
  return null
}

export function resolveField(content, key) {
  const field = homeFields[key]
  if (!field) return ''
  return validateField(field.kind, content?.[key]) ?? field.value
}

export function knownFields(content) {
  if (!content || typeof content !== 'object') return {}
  return Object.fromEntries(Object.entries(homeFields).flatMap(([key, field]) => {
    const value = validateField(field.kind, content[key])
    return value === null || value === validateField(field.kind, field.value) ? [] : [[key, value]]
  }))
}

export function sameContent(left, right) {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key])
}
