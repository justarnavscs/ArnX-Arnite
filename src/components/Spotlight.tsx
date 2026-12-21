import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { ArrowUpRight, BookOpen, Bot, ChevronLeft, ChevronRight, Store } from 'lucide-react'
import { featureDestination, featurePosition, featureSpring, featureVelocity, recordFeatureSample, type GestureSample } from './feature-motion'
import './spotlight-motion.css'

type Gesture = {
  id: number
  x: number
  y: number
  width: number
  origin: number
  interrupted: boolean
  horizontal: boolean
  tilt: number | null
  vertical: boolean
  samples: GestureSample[]
}
const intentDistance = 9

export function Spotlight({ value }: { value: (key: string) => string }) {
  const [index, select] = useState(0)
  const instructions = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const frame = useRef(0)
  const position = useRef(0)
  const current = useRef(0)
  const gesture = useRef<Gesture | null>(null)
  const blockClick = useRef(false)
  const refocus = useRef(false)
  const slides = [
    { title: value('shopx-trp'), type: 'Retail software', href: '#shopx-trp', Icon: Store },
    { title: value('jarvis-i-robot'), type: 'Voice & robotics', href: value('projects-jarvis-html'), Icon: Bot },
    { title: value('book-title-rewire-your-mind-brain-wash'), type: 'From my bookshelf', href: '#writing', Icon: BookOpen },
  ]
  const last = slides.length - 1

  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  useEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    track.current?.querySelector<HTMLAnchorElement>('[data-feature-active] a')?.focus({ preventScroll: true })
  }, [index])

  function reducedMotion() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('pref-reduced')
  }
  function present(next: number) {
    position.current = next
    track.current?.style.setProperty('--feature-offset', `${-next * 100}%`)
  }
  function stop() {
    cancelAnimationFrame(frame.current)
    frame.current = 0
  }
  function commit(next: number) {
    if (next !== current.current && track.current?.contains(document.activeElement)) refocus.current = true
    present(next)
    current.current = next
    select(next)
  }
  function settle(next: number, velocity: number) {
    stop()
    const start = position.current
    if (reducedMotion() || Math.abs(start - next) < .001) {
      commit(next)
      return
    }
    const began = performance.now()
    const tick = (time: number) => {
      const elapsed = Math.max(0, (time - began) / 1000)
      const step = featureSpring(start, next, velocity, elapsed)
      if (reducedMotion() || elapsed > .62 || (Math.abs(step.position - next) < .001 && Math.abs(step.velocity) < .02)) {
        frame.current = 0
        commit(next)
        return
      }
      present(step.position)
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }
  function clearGesture() {
    const g = gesture.current
    gesture.current = null
    const element = viewport.current
    element?.removeAttribute('data-dragging')
    element?.style.removeProperty('--feature-tilt')
    if (g && element?.hasPointerCapture(g.id)) element.releasePointerCapture(g.id)
    return g
  }
  function choose(step: number) {
    const g = clearGesture()
    if (g?.horizontal) blockClick.current = true
    stop()
    commit((current.current + step + slides.length) % slides.length)
  }
  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    refocus.current = event.target instanceof Element && Boolean(event.target.closest('.spotlight-viewport'))
    choose(event.key === 'ArrowRight' ? 1 : -1)
  }
  function onDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) { blockClick.current = false; return }
    if (!event.currentTarget.clientWidth) return
    const interrupted = Boolean(frame.current)
    stop()
    blockClick.current = interrupted
    gesture.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: event.currentTarget.clientWidth,
      origin: position.current,
      interrupted,
      horizontal: false,
      tilt: null,
      vertical: false,
      samples: [{ time: event.timeStamp, position: position.current }],
    }
  }
  function updateDrag(event: PointerEvent<HTMLDivElement>, g: Gesture) {
    const dx = event.clientX - g.x
    const dy = event.clientY - g.y
    if (!g.horizontal) {
      if (g.vertical || Math.max(Math.abs(dx), Math.abs(dy)) < intentDistance) return
      blockClick.current = true
      if (Math.abs(dy) >= Math.abs(dx)) { g.vertical = true; return }
      if (Math.abs(dx) < Math.abs(dy) * 1.2) return
      g.horizontal = true
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.setAttribute('data-dragging', '')
    }
    const next = featurePosition(g.origin - dx / g.width, last)
    recordFeatureSample(g.samples, event.timeStamp, next)
    if (!reducedMotion()) {
      present(next)
      // Reuse the drag's cached width and skip sub-quarter-degree updates.
      // This has no geometry reads, frame loop, or vertical-scroll effect.
      const tilt = Math.round(Math.max(-8, Math.min(8, dx / g.width * 19)) * 4) / 4
      if (g.tilt !== tilt) {
        g.tilt = tilt
        event.currentTarget.style.setProperty('--feature-tilt', `${tilt}deg`)
      }
    }
  }
  function onMove(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (g?.id === event.pointerId) updateDrag(event, g)
  }
  function onUp(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== event.pointerId) return
    if (g.horizontal) {
      // The pointer-up position can be newer than the last move that arrived.
      const next = featurePosition(g.origin - (event.clientX - g.x) / g.width, last)
      const previous = g.samples.at(-1)
      if (previous?.position !== next) recordFeatureSample(g.samples, event.timeStamp, next)
      if (!reducedMotion()) present(next)
    }
    clearGesture()
    if (!g.horizontal) {
      if (g.interrupted) settle(featureDestination(position.current, 0, last), 0)
      return
    }
    const release = g.samples.at(-1)?.position ?? g.origin
    const velocity = featureVelocity(g.samples, event.timeStamp)
    settle(featureDestination(release, velocity, last), velocity)
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (g?.id !== event.pointerId) return
    clearGesture()
    if (g.horizontal || g.interrupted) settle(current.current, 0)
  }
  function preventDragClick(event: MouseEvent<HTMLDivElement>) {
    if (!blockClick.current || event.detail === 0) return
    blockClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  return <aside className="spotlight frost" aria-label="Featured work" aria-roledescription="carousel" aria-describedby={instructions} onKeyDown={onKey}>
    <p id={instructions} className="sr-only">Swipe sideways, drag, or use the Previous feature and Next feature buttons to browse.</p>
    <div className="spot-top"><span>Featured work</span>
      <div className="slide-controls">
        <button type="button" aria-label="Previous feature" onClick={() => choose(-1)}><ChevronLeft size={17}/></button>
        <button type="button" aria-label="Next feature" onClick={() => choose(1)}><ChevronRight size={17}/></button>
      </div>
    </div>
    <div ref={viewport} className="spotlight-viewport" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
      onPointerCancel={cancel} onLostPointerCapture={(event) => {
        // Touch may transfer implicit capture from the link to the viewport.
        // Only loss of the viewport's own capture ends the drag.
        if (event.target === event.currentTarget) cancel(event)
      }} onPointerLeave={(event) => { if (!gesture.current?.horizontal) cancel(event) }}
      onDragStart={(event) => event.preventDefault()} onClickCapture={preventDragClick}>
      <div ref={track} className="spotlight-track">
        {slides.map(({ title, type, href, Icon }, i) => <div className="spotlight-slide" key={type} inert={i !== index}
          role="group" aria-roledescription="slide" aria-hidden={i === index ? undefined : true} aria-label={`${i + 1} of ${slides.length}`}
          data-feature-active={i === index ? '' : undefined}>
          <a href={href} draggable={false} tabIndex={i === index ? undefined : -1}>
            <span className="tile"><Icon size={26} strokeWidth={1.6}/></span>
            <span><strong>{title}</strong><small>{type}</small></span><ArrowUpRight size={22} />
          </a>
        </div>)}
      </div>
    </div>
    <p role="status" className="sr-only">{index + 1} of {slides.length}: {slides[index].title}</p>
    <div className="progress" aria-hidden="true">{slides.map(({ type }, i) => <i key={type} className={index === i ? 'current' : ''} />)}</div>
  </aside>
}
