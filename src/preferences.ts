export const defaults = { solid: false, reduced: false, large: false, contrast: false, ads: false, haptics: false, analytics: false }
export type Preferences = typeof defaults
const key = 'arnite.display.v1'
export function readPreferences(): Preferences {
  const result = { ...defaults }
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}')
    for (const k of Object.keys(result) as (keyof Preferences)[]) result[k] = raw?.[k] === true
  } catch { /* Storage may be unavailable. */ }
  return result
}
export function applyPreferences(p: Preferences) {
  for (const [name, enabled] of Object.entries(p)) {
    if (name !== 'analytics') document.documentElement.classList.toggle('pref-' + name, enabled)
  }
}
export function savePreferences(p: Preferences) {
  applyPreferences(p)
  try {
    localStorage.setItem(key, JSON.stringify(p))
    return true
  } catch { return false }
}
