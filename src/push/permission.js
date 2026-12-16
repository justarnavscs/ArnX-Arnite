import { useSyncExternalStore } from 'react'

function permission() {
  if (!window.isSecureContext || !('Notification' in window) ||
      !('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported'
  return Notification.permission
}

function observe(refresh) {
  let status
  let watching = true
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  navigator.permissions?.query({ name: 'notifications' }).then((result) => {
    if (!watching) return
    status = result
    status.addEventListener('change', refresh)
    refresh()
  }).catch(() => {})
  return () => {
    watching = false
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', refresh)
    status?.removeEventListener('change', refresh)
  }
}

// No requestPermission() here. Only the deliberate opt-in button can prompt.
export function usePushPermission() {
  return useSyncExternalStore(observe, permission, () => 'unsupported')
}
