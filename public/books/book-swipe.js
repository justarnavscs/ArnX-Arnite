// Touch-only gesture on the detail cover; never intercept vertical scrolling.
const cover = document.querySelector('[data-book-swipe]')
let swipeStart = null
if (cover) {
  cover.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && e.isPrimary) swipeStart = {id:e.pointerId,x:e.clientX,y:e.clientY}
  }, {passive:true})
  cover.addEventListener('pointercancel', () => { swipeStart = null }, {passive:true})
  cover.addEventListener('pointerup', e => {
    const start = swipeStart
    swipeStart = null
    if (!start || start.id !== e.pointerId) return
    const dx=e.clientX-start.x, dy=e.clientY-start.y
    if (Math.abs(dx)<72 || Math.abs(dx)<Math.abs(dy)*1.6) return
    const link = document.querySelector(dx<0 ? '.detail-pager a[rel="next"]' : '.detail-pager a[rel="prev"]')
    if (link) window.location.assign(link.href)
  }, {passive:true})
}
