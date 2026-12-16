import { knownFields } from './fields'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

// Read only the public version. Do not send a stored auth session or load the SDK.
export async function loadPublicContent(signal) {
  if (!url || !key) return {}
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
    if (!response.ok) return {}
    const rows = await response.json()
    return knownFields(rows?.[0]?.content)
  } catch {
    return {}
  }
}
