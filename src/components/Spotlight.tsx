import { useState } from 'react'
import { ArrowUpRight, BookOpen, Bot, ChevronLeft, ChevronRight, Store } from 'lucide-react'

export function Spotlight({ value }: { value: (key: string) => string }) {
  const [index, select] = useState(0)
  const slides = [
    { title: value('shopx-trp'), type: 'Retail software', href: '#shopx-trp', Icon: Store },
    { title: value('jarvis-i-robot'), type: 'Voice & robotics', href: value('projects-jarvis-html'), Icon: Bot },
    { title: value('book-title-rewire-your-mind-brain-wash'), type: 'From my bookshelf', href: '#writing', Icon: BookOpen },
  ]
  const { title, type, href, Icon } = slides[index]
  return <aside className="spotlight frost" aria-label="Featured work" aria-roledescription="carousel">
    <div className="spot-top"><span>Featured work</span>
      <div className="slide-controls">
        <button aria-label="Previous feature" onClick={() => select((index + slides.length - 1) % slides.length)}><ChevronLeft size={17}/></button>
        <button aria-label="Next feature" onClick={() => select((index + 1) % slides.length)}><ChevronRight size={17}/></button>
      </div>
    </div>
    <a href={href} aria-live="polite" key={index}>
      <span className="tile"><Icon size={26} strokeWidth={1.6}/></span>
      <span><strong>{title}</strong><small>{type}</small></span><ArrowUpRight size={22} />
    </a>
    <div className="progress" aria-hidden="true">{slides.map((slide, i) => <i key={slide.href} className={index === i ? 'current' : ''} />)}</div>
  </aside>
}
