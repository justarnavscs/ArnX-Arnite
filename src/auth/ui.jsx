import { Settings2 } from 'lucide-react'
import Link from '../components/Link'
import { PolicyLinks } from './PolicyLinks'

export function Shell({ title, subtitle, wide = false, children }) {
  return (
    <div className="portal app-shell">
      <header className="border-b border-black/10">
        <div className="mx-auto flex h-20 max-w-5xl items-center justify-between px-6">
          <Link href="/" className="flex items-center gap-3">
            <img src="/logo.png" alt="" className="h-10 w-10 rounded-full object-cover" />
            <span className="text-sm font-black uppercase tracking-[0.2em]">The Studio ArnX</span>
          </Link>
          <a href="/settings" aria-label="Settings" className="circle"><Settings2 size={20}/></a>
        </div>
      </header>
      <main className={`mx-auto px-6 py-14 ${wide ? 'max-w-5xl' : 'max-w-md'}`}>
        {title && <h1 className="text-3xl font-black tracking-tight">{title}</h1>}
        {subtitle && <p className="mt-2 text-sm leading-6 text-[#68645e]">{subtitle}</p>}
        <div className="mt-8">{children}</div>
      </main>
      <footer className="mx-auto max-w-5xl px-6 pb-8 text-sm"><PolicyLinks /></footer>
    </div>
  )
}

export function Field({ label, id, ...props }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-bold uppercase tracking-[.15em] text-[#806342]">{label}</label>
      <input
        id={id}
        {...props}
        className="w-full rounded-xl border border-black/15 bg-white px-4 py-3 text-sm outline-none transition focus:border-[#98764e] focus:ring-2 focus:ring-[#b89b72]/30"
      />
    </div>
  )
}

export function Button({ busy = false, variant = 'primary', type = 'button', children, ...props }) {
  const look = variant === 'primary'
    ? 'bg-[#252421] text-white hover:bg-[#98764e]'
    : 'border border-black/20 hover:border-[#98764e] hover:text-[#806342]'
  return (
    <button
      type={type}
      {...props}
      disabled={busy || props.disabled}
      className={`inline-flex w-full items-center justify-center rounded-full px-6 py-3.5 text-sm font-bold transition disabled:cursor-not-allowed disabled:opacity-60 ${look}`}
    >
      {busy ? 'Please wait…' : children}
    </button>
  )
}

export function Alert({ kind = 'error', children }) {
  if (!children) return null
  const look = kind === 'error'
    ? 'border-red-300 bg-red-50 text-red-800'
    : 'border-[#b89b72]/50 bg-white text-[#4a433a]'
  return (
    <p role={kind === 'error' ? 'alert' : 'status'} className={`rounded-xl border px-4 py-3 text-sm leading-6 ${look}`}>
      {children}
    </p>
  )
}
