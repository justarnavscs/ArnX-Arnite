export const STAFF_IDLE_MS = 15 * 60 * 1000
export const STAFF_IDLE_WARNING_MS = 60 * 1000

const preferenceKey = 'arnite.staff-idle.enabled.v1'
const activityKey = 'arnite.staff-idle.activity.v1'
const preferenceEvent = 'arnite-staff-idle-preference'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

export const isIdleStaffRole = (role) => ['owner', 'admin', 'moderator', 'writer', 'co_owner', 'managing_director'].includes(role)

export function sessionActivityId(session) {
  // This is an opaque, per-session namespace for a local timer only. Decoding
  // an ID here supplies neither authorization nor a verified identity.
  const payload = session?.access_token?.split('.')[1]
  if (!payload || !/^[\w-]{1,24000}$/.test(payload)) return null
  try {
    const id = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')))?.session_id
    return typeof id === 'string' && uuid.test(id) ? id.toLowerCase() : null
  } catch {
    return null
  }
}

export function readStaffIdlePreference() {
  try {
    return window.localStorage.getItem(preferenceKey) === '1'
  } catch {
    return false
  }
}

export function writeStaffIdlePreference(enabled) {
  try {
    if (readStaffIdlePreference() === enabled) return true
    if (enabled) {
      // Reset the optional timer at the moment the user explicitly opts in.
      window.localStorage.removeItem(activityKey)
      window.localStorage.setItem(preferenceKey, '1')
    } else {
      window.localStorage.removeItem(preferenceKey)
      window.localStorage.removeItem(activityKey)
    }
    window.dispatchEvent(new Event(preferenceEvent))
    return true
  } catch {
    return false
  }
}

export function subscribeStaffIdlePreference(callback) {
  const onStorage = (event) => { if (!event.key || event.key === preferenceKey) callback() }
  window.addEventListener(preferenceEvent, callback)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(preferenceEvent, callback)
    window.removeEventListener('storage', onStorage)
  }
}

function readActivity(id) {
  try {
    const value = JSON.parse(window.localStorage.getItem(activityKey))
    return value?.id === id && Number.isSafeInteger(value.at) && value.at > 0 ? value : null
  } catch {
    return null
  }
}

function writeActivity(id, at, expired = false) {
  try {
    window.localStorage.setItem(activityKey, JSON.stringify({ id, at, expired }))
  } catch {
    // Current-tab timeout still works while this already opted-in page is open.
  }
}

export function watchStaffIdle(id, { onPhase, onExpired }) {
  let timer
  let stopped = false
  let expired = false
  let latestPhase
  const stored = readActivity(id)
  let lastActivity = stored?.at ?? Date.now()
  if (!stored) writeActivity(id, lastActivity)

  function phase(next) {
    if (latestPhase !== next) onPhase(next)
    latestPhase = next
  }

  function assess(activity = false) {
    clearTimeout(timer)
    if (stopped || expired || !readStaffIdlePreference()) return
    const now = Date.now()
    const shared = readActivity(id)
    if (shared) lastActivity = Math.max(lastActivity, shared.at)
    // Check the old deadline before recording every interaction. A click when
    // resuming a frozen tab cannot renew an already expired workspace.
    if (shared?.expired === true || lastActivity > now + 5_000 || now - lastActivity >= STAFF_IDLE_MS) {
      expired = true
      if (shared?.expired !== true) writeActivity(id, lastActivity, true)
      phase('expired')
      onExpired()
      return
    }
    if (activity) {
      lastActivity = now
      if (!shared || now - shared.at >= 1_000 || latestPhase === 'warning') writeActivity(id, now)
    }
    const remaining = STAFF_IDLE_MS - Math.max(0, now - lastActivity)
    phase(remaining <= STAFF_IDLE_WARNING_MS ? 'warning' : 'active')
    timer = setTimeout(assess, remaining <= STAFF_IDLE_WARNING_MS ? remaining : remaining - STAFF_IDLE_WARNING_MS)
  }

  const activity = (event) => {
    if (!event.isTrusted || document.hidden || (event.type === 'keydown' && event.repeat)) return
    assess(true)
  }
  const wake = () => assess(false)
  const sharedChange = (event) => { if (!event.key || event.key === activityKey) assess(false) }
  const options = { passive: true, capture: true }
  const activityEvents = ['pointerdown', 'keydown', 'wheel']
  for (const event of activityEvents) window.addEventListener(event, activity, options)
  window.addEventListener('focus', wake)
  window.addEventListener('pageshow', wake)
  window.addEventListener('storage', sharedChange)
  document.addEventListener('visibilitychange', wake)
  assess()

  return {
    activity,
    stop() {
      stopped = true
      clearTimeout(timer)
      for (const event of activityEvents) window.removeEventListener(event, activity, options)
      window.removeEventListener('focus', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('storage', sharedChange)
      document.removeEventListener('visibilitychange', wake)
    },
  }
}
