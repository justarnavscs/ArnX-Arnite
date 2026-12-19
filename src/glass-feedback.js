// The light is decoration only. Native click, focus, selection, scrolling,
// context menus and navigation still belong to the control and browser.
const elements = [
  '.topbar :is(.desk-nav a,.desk-sign,.circle,.install-button,.phone-nav a)',
  '.studio :is(.actions a,.socials .circle,.slide-controls button,.shelf a)',
  '.preferences :is(.switcher a,.solid-btn,.reset)',
  '.app-shell :is(header .circle,button.rounded-full)',
].join(',')
const groups = '.topbar,.actions,.socials,.slide-controls,.shelf,.switcher'
const reach = 22

export function listenForGlassFeedback() {
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const transparency = matchMedia('(prefers-reduced-transparency: reduce)')
  let light
  let down
  let frame = 0
  let aim
  let hold
  let group
  let groupControls
  const glassAvailable = () => !motion.matches && !transparency.matches
    && !document.documentElement.matches('.pref-reduced,.pref-solid')
  const usable = (control) => control && !control.matches(':disabled,[aria-disabled="true"],[aria-busy="true"]')
  const controlAt = (target) => {
    const control = target instanceof Element ? target.closest(elements) : null
    return usable(control) ? control : null
  }
  const clearLight = () => {
    if (!light) return
    light.removeAttribute('data-glass-lit')
    light.style.removeProperty('--glass-x')
    light.style.removeProperty('--glass-y')
    light.style.removeProperty('--glass-intensity')
    light = null
  }
  const clearAim = () => {
    cancelAnimationFrame(frame)
    frame = 0
    aim = group = groupControls = null
    clearLight()
  }
  const release = () => {
    clearTimeout(hold)
    if (!down) return
    down.control.removeAttribute('data-glass-press')
    down = null
  }
  const reset = () => {
    release()
    clearAim()
  }

  const updateLight = () => {
    frame = 0
    if (!aim || !glassAvailable()) { clearAim(); return }
    const { x, y, direct, nextGroup } = aim
    if (group !== nextGroup) {
      group = nextGroup
      groupControls = group?.querySelectorAll(elements)
    }
    let nearest
    for (const control of direct ? [direct] : groupControls ?? []) {
      if (!usable(control)) continue
      const rect = control.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const dx = Math.max(rect.left - x, x - rect.right, 0)
      const dy = Math.max(rect.top - y, y - rect.bottom, 0)
      const distance = Math.hypot(dx, dy)
      if (distance > reach || (nearest && nearest.distance <= distance)) continue
      nearest = { control, rect, distance }
    }
    if (light !== nearest?.control) clearLight()
    if (!nearest) return
    light = nearest.control
    light.style.setProperty('--glass-x', `${Math.round(x - nearest.rect.left)}px`)
    light.style.setProperty('--glass-y', `${Math.round(y - nearest.rect.top)}px`)
    light.style.setProperty('--glass-intensity', String(1 - nearest.distance / (reach + 1)))
    light.setAttribute('data-glass-lit', '')
  }

  const onMove = (event) => {
    const { clientX: x, clientY: y, pointerId, pointerType, target } = event
    if (down?.id === pointerId && Math.hypot(x - down.x, y - down.y) > 10) release()
    if (pointerType !== 'mouse' || event.buttons !== 0 || !glassAvailable()) return
    const direct = controlAt(target)
    const nextGroup = target instanceof Element ? target.closest(groups) : null
    if (!direct && !nextGroup) { if (frame || light || group) clearAim(); return }
    aim = { x, y, direct, nextGroup }
    if (!frame) frame = requestAnimationFrame(updateLight)
  }
  const onDown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    release()
    clearAim()
    const control = controlAt(event.target)
    if (!control) return
    down = { control, id: event.pointerId, x: event.clientX, y: event.clientY }
    control.setAttribute('data-glass-press', 'down')
    hold = setTimeout(() => {
      if (down?.control === control && control.isConnected && usable(control)) {
        control.setAttribute('data-glass-press', 'held')
      }
    }, 240)
  }
  const onUp = (event) => { if (down?.id === event.pointerId) release() }
  const passive = { passive: true, capture: true }
  document.addEventListener('pointerdown', onDown, passive)
  document.addEventListener('pointermove', onMove, passive)
  document.addEventListener('pointerup', onUp, passive)
  document.addEventListener('pointercancel', onUp, passive)
  document.addEventListener('contextmenu', reset, passive)
  document.addEventListener('scroll', reset, passive)
  document.addEventListener('visibilitychange', reset, passive)
  document.documentElement.addEventListener('pointerleave', reset, { passive: true })
  window.addEventListener('blur', reset, { passive: true })
  window.addEventListener('resize', reset, { passive: true })
  motion.addEventListener?.('change', reset)
  transparency.addEventListener?.('change', reset)
}
