import { isAndroidApp } from '../lib/android'
import { knownFields } from './fields'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

// Read only the public version. Do not send a stored auth session or load the SDK.
export async function loadPublicContent(signal, unavailable = {}) {
  if (!url || !key) return unavailable
  try {
    const request = new URL('/rest/v1/arnite_site_versions', url)
    request.searchParams.set('stage', 'eq.published')
    request.searchParams.set('select', 'content')
    const response = await fetch(request, {
      headers: { apikey: key },
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      signal,
    })
    if (!response.ok) return unavailable
    const rows = await response.json()
    return knownFields(rows?.[0]?.content)
  } catch {
    return unavailable
  }
}


// Only public, known content fields are persisted for offline viewing.
const androidCache = 'arnite-public-content-v1'
export async function loadAndroidPublicContent(signal, show) {
  if (!isAndroidApp) return
  let cached
  try {
    const saved = localStorage.getItem(androidCache)
    if (saved !== null) cached = knownFields(JSON.parse(saved))
  } catch { /* unavailable storage */ }
  if (cached) show(cached)
  else {
    try {
      const response = await fetch('/public-profile.json', { signal, credentials: 'omit', redirect: 'error' })
      if (response.ok && !signal.aborted) show(knownFields(await response.json()))
    } catch { /* Baseline remains available even without the snapshot. */ }
  }
  const live = await loadPublicContent(signal, null)
  if (signal.aborted || live === null) return
  show(live)
  try { localStorage.setItem(androidCache, JSON.stringify(live)) } catch { /* unavailable storage */ }
}
