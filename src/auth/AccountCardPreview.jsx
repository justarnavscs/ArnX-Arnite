import './account-card-preview.css'

// Only the draft display name reaches this component; no identity, credential or
// network access. React renders text rather than interpreting user-supplied HTML.
export default function AccountCardPreview({ name, draft }) {
  const displayName = name.trim() || 'Your display name'
  const initials = displayName === 'Your display name'
    ? 'A' : displayName.split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0] || '').join('').toLocaleUpperCase()
  function reset(e) {
    const card=e.currentTarget
    card.style.removeProperty('--card-rx')
    card.style.removeProperty('--card-ry')
    card.style.removeProperty('--card-shine')
    card.removeAttribute('data-card-held')
  }
  function follow(e) {
    if (e.pointerType !== 'mouse' || window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.classList.contains('pref-reduced')) return
    const card=e.currentTarget
    const box=card.getBoundingClientRect()
    if (!box.width || !box.height) return
    const x=Math.max(0,Math.min(1,(e.clientX-box.left)/box.width))
    const y=Math.max(0,Math.min(1,(e.clientY-box.top)/box.height))
    card.style.setProperty('--card-rx', ((.5-y)*5).toFixed(2)+'deg')
    card.style.setProperty('--card-ry', ((x-.5)*5).toFixed(2)+'deg')
    card.style.setProperty('--card-shine', ((x-.5)*24).toFixed(1)+'%')
  }
  return (
    <section aria-label="Live profile card" className="account-preview-frame">
      <div className="account-preview-card" onPointerMove={follow} onPointerLeave={reset}
        onPointerDown={e=>e.currentTarget.setAttribute('data-card-held','')}
        onPointerUp={reset} onPointerCancel={reset}>
        <div className="account-preview-top">
          <span className="account-preview-wordmark">ARNITE</span>
          <span className="account-preview-edition">Profile preview</span>
        </div>
        <div className="account-preview-person">
          <div aria-hidden="true" className="account-preview-avatar">{initials}</div>
          <div className="account-preview-content">
            <span className="account-preview-caption">DISPLAY NAME</span>
            <p className="account-preview-name" data-testid="draft-display-name">{displayName}</p>
          </div>
        </div>
        <footer className="account-preview-footer">
          <span className="account-preview-state" aria-live="polite" aria-atomic="true">{draft ? 'Unsaved changes' : 'Saved profile'}</span>
          <span aria-hidden="true">THE STUDIO ARNX</span>
        </footer>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[#68645e]">A private preview as you type. Nothing is stored until you select Save profile.</p>
    </section>
  )
}
