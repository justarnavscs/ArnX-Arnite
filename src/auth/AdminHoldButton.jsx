import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, ShieldCheck } from 'lucide-react'
import Link from '../components/Link'
import { navigate } from '../lib/route'
import './admin-hold.css'

const HOLD_MS = 650
const MOVE_TOLERANCE = 12
const DESTINATION = '/admin'

export default function AdminHoldButton() {
  const hintId = useId()
  const [phase, setPhase] = useState('idle')
  const pointer = useRef(null)
  const timer = useRef(0)
  const opened = useRef(false)

  const reset = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = 0
    pointer.current = null
    setPhase('idle')
  }, [])

  useEffect(() => {
    // Observe a lost gesture without taking pointer capture or blocking scrolling.
    document.addEventListener('scroll', reset, { passive: true, capture: true })
    document.addEventListener('visibilitychange', reset)
    window.addEventListener('blur', reset)
    return () => {
      window.clearTimeout(timer.current)
      document.removeEventListener('scroll', reset, true)
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('blur', reset)
    }
  }, [reset])

  function open() {
    if (opened.current) return
    opened.current = true
    navigate(DESTINATION)
  }

  function begin(event) {
    if (opened.current || pointer.current || !event.isPrimary || event.button !== 0
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    pointer.current = { id: event.pointerId, time: performance.now(), ready: false, x: event.clientX, y: event.clientY }
    setPhase('holding')
    timer.current = window.setTimeout(() => {
      if (!pointer.current) return
      pointer.current.ready = true
      setPhase('armed')
    }, HOLD_MS)
  }

  function movedTooFar(event, start) {
    return Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE
  }

  function move(event) {
    const active = pointer.current
    if (active?.id === event.pointerId && movedTooFar(event, active)) reset()
  }

  function end(event) {
    const active = pointer.current
    if (!active || active.id !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom
    const confirmed = active.ready && inside && !movedTooFar(event, active) && performance.now() - active.time >= HOLD_MS
    reset()
    // Finalize on release, never on a timer; moving away can still cancel.
    if (confirmed) open()
  }

  function cancel(event) {
    if (pointer.current?.id === event.pointerId) reset()
  }

  return <div className="admin-entry">
    <button className="admin-hold" type="button" aria-label="Open admin panel" aria-describedby={hintId}
      style={{ '--admin-hold-duration': HOLD_MS + 'ms' }} data-hold-phase={phase}
      onPointerDown={begin} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel}
      onPointerLeave={cancel} onLostPointerCapture={cancel} onBlur={reset}
      onContextMenu={(event) => { if (pointer.current) event.preventDefault() }}
      onClick={(event) => {
        // Keyboard and assistive activation have no click count. A normal
        // pointer click never substitutes for a completed pointer hold.
        if (event.detail === 0 && !event.nativeEvent.pointerType && !event.nativeEvent.sourceCapabilities?.firesTouchEvents) {
          reset()
          open()
        }
      }}>
      <span className="admin-hold__fill" aria-hidden="true" />
      <ShieldCheck size={20} aria-hidden="true" />
      <span className="admin-hold__labels" aria-hidden="true">
        <strong>Open admin panel</strong>
        <small>{phase === 'armed' ? 'Release to open' : phase === 'holding' ? 'Keep holding…' : 'Hold, then release'}</small>
      </span>
      <ArrowUpRight size={17} aria-hidden="true" />
    </button>
    <p className="admin-entry__note" id={hintId}>Hold and release, or press Enter or Space on the button.</p>
    <Link href={DESTINATION} className="admin-entry__link" aria-label="Open admin panel without holding">Open without holding</Link>
  </div>
}
