// Only aggregate state can leave the server. A sending-only key can legitimately
// be refused here. Never upgrade its permissions just to monitor the domain.
export async function senderStatus(env, request = fetch) {
  const key = env.RESEND_API_KEY
  const domain = env.ARNITE_MAIL_FROM?.trim().match(/@([a-z0-9.-]+)>?$/i)?.[1]?.toLowerCase()
  if (!key) return 'missing_key'
  if (!domain) return 'missing_sender'
  try {
    const result = await request('https://api.resend.com/domains', {
      method: 'GET', headers: { Authorization: 'Bearer ' + key },
      signal: AbortSignal.timeout(4000), cache: 'no-store', redirect: 'error', credentials: 'omit',
    })
    if ([400, 401, 403].includes(result.status)) {
      const error = await result.json().catch(() => null)
      if (error?.name === 'restricted_api_key' && result.status === 401) return 'send_only'
      if (error?.name === 'suspended_api_key' || (error?.name === 'restricted_api_key' && result.status === 403)) return 'inactive'
      if (result.status === 403) return 'restricted'
      return 'rejected'
    }
    if (result.status === 429) return 'limited'
    if (!result.ok) return 'unavailable'
    const list = await result.json()
    if (!Array.isArray(list?.data)) return 'unavailable'
    const item = list.data.find(d => d?.name?.toLowerCase() === domain)
    if (!item) return list.has_more ? 'unlisted' : 'missing_domain'
    return item.status === 'verified' ? 'verified' : 'pending'
  } catch { return 'unavailable' }
}
