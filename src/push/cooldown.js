export const BROADCAST_SECONDS = 300

export function recentBroadcast(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return null
  const last = rows.find(row => row?.channel === 'browser' && Number.isFinite(Date.parse(row.at)))
  if (!last) return null
  const remaining = Math.ceil((Date.parse(last.at) + BROADCAST_SECONDS * 1000 - now) / 1000)
  return { retryAfter: Math.min(BROADCAST_SECONDS, Math.max(0, remaining)),
    attempted: Number.isSafeInteger(last.attempted) ? last.attempted : null,
    accepted: Number.isSafeInteger(last.accepted) ? last.accepted : null }
}

export function formatWait(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
