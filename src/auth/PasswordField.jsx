import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

// Only account passwords opt into this control. Verification codes keep their original masked fields.
export default function PasswordField({ label, id, visibilityLabel = 'Show password', ...props }) {
  const [visible, setVisible] = useState(false)
  const Icon = visible ? EyeOff : Eye

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-bold uppercase tracking-[.15em] text-[#806342]">{label}</label>
      <div className="relative">
        <input
          {...props}
          id={id}
          type={visible ? 'text' : 'password'}
          spellCheck={false}
          autoCapitalize="none"
          className="min-h-12 w-full rounded-xl border border-black/15 bg-white py-3 pl-4 pr-14 text-sm outline-none motion-safe:transition-[border-color,box-shadow] motion-safe:duration-150 motion-reduce:transition-none focus:border-[#98764e] focus:ring-2 focus:ring-[#b89b72]/30"
        />
        <button
          type="button"
          aria-label={visibilityLabel}
          aria-pressed={visible}
          aria-controls={id}
          title={visible ? 'Hide password' : 'Show password'}
          disabled={props.disabled}
          onClick={() => setVisible(current => !current)}
          className="absolute inset-y-0 right-1 my-auto inline-flex h-11 w-11 items-center justify-center rounded-lg text-[#68645e] hover:bg-[#98764e]/10 hover:text-[#806342] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#806342] motion-safe:transition-colors motion-safe:duration-150 motion-reduce:transform-none motion-reduce:transition-none disabled:opacity-60"
        >
          <Icon aria-hidden="true" size={19} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  )
}
