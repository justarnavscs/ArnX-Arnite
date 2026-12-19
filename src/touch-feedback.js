export function supportsTouchVibration() {
  return typeof navigator.vibrate === 'function' && window.matchMedia('(any-pointer: coarse)').matches
}

// The click target can be a child icon React replaces during the click.
// The event path still references the same control after that render.
const touchControl = (event) => event.composedPath().find(node => node instanceof Element &&
  node.matches('.topbar button.nav-toggle, .slide-controls button')) || null

// Pair a trusted touch sequence with a real click. Compatibility click events
// are not guaranteed to carry pointerType, including in Android WebViews.
export function listenForTouchFeedback() {
  let start
  let released
  const passive = { passive: true }
  document.addEventListener('pointerdown', (event) => {
    start = released = null
    const control = touchControl(event)
    if (event.isTrusted && event.isPrimary && event.pointerType === 'touch' && control) {
      start = { control, id: event.pointerId, x: event.clientX, y: event.clientY }
    }
  }, passive)
  document.addEventListener('pointercancel', (event) => {
    if (start?.id === event.pointerId) start = released = null
  }, passive)
  document.addEventListener('pointerup', (event) => {
    if (!event.isTrusted || !start || start.id !== event.pointerId) return
    if (touchControl(event) === start.control &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 10) {
      released = { control: start.control, time: performance.now() }
    }
    start = null
  }, passive)
  document.addEventListener('click', (event) => {
    const control = touchControl(event)
    const touched = Boolean(released?.control === control && performance.now() - released.time <= 500)
    if (event.isTrusted) released = null
    if (!touched || !event.isTrusted || event.detail < 1 || event.defaultPrevented ||
        document.visibilityState !== 'visible' ||
        !document.documentElement.classList.contains('pref-haptics') || !supportsTouchVibration() ||
        control.matches(':disabled,[aria-disabled="true"],[aria-busy="true"]')) return
    try { navigator.vibrate(12) } catch { /* Device or system may decline. */ }
  }, passive)
}
