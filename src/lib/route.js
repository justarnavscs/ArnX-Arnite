import { useSyncExternalStore } from 'react'

// Minimal History-API router. The server snapshot is always '/', so the
// prerendered portfolio HTML hydrates cleanly and auth pages swap in after.
export const AUTH_PATHS = ['/settings', '/install', '/signin', '/signup', '/verify', '/forgot', '/reset', '/account', '/account-activity', '/active-devices', '/admin', '/editor', '/site-editor', '/notifications', '/newsletter-admin', '/browser-notifications', '/push-editor']

const listeners = new Set()

function subscribe(callback) {
  listeners.add(callback)
  window.addEventListener('popstate', callback)
  return () => {
    listeners.delete(callback)
    window.removeEventListener('popstate', callback)
  }
}

export function navigate(path, { replace = false } = {}) {
  if (window.location.pathname === path) return
  window.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  window.scrollTo(0, 0)
  listeners.forEach((callback) => callback())
}

const normalize = (path) => path.replace(/\/+$/, '') || '/'

export const currentPath = () => normalize(window.location.pathname)

export function usePath() {
  return normalize(useSyncExternalStore(subscribe, () => window.location.pathname, () => '/'))
}

export const isBlogPath = (path) => path === '/blog' || /^\/blog\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path)
export const isAuthPath = (path) => AUTH_PATHS.includes(path) || isBlogPath(path)
