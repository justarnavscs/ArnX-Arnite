export function supportsTouchVibration() {
  return typeof navigator.vibrate === 'function' && window.matchMedia('(any-pointer: coarse)').matches
}

// Only actual touch clicks on the intended portfolio controls. Never pulse for
// a swipe, a rejected action, a keypress, a script-generated event, or a timer.
export function listenForTouchFeedback() {
  document.addEventListener('click', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.pointerType !== 'touch' ||
        document.visibilityState !== 'visible' ||
        !document.documentElement.classList.contains('pref-haptics') || !supportsTouchVibration()) return
    const control = event.target instanceof Element
      ? event.target.closest('.topbar button.nav-toggle, .slide-controls button')
      : null
    if (!control || control.matches(':disabled,[aria-disabled="true"],[aria-busy="true"]')) return
    try { navigator.vibrate(12) } catch { /* Device or system may decline. */ }
  })
}
