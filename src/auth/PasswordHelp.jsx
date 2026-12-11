import { useState } from 'react'
import { passwordRules, suggestPassword } from './passwords'

export default function PasswordHelp({ password, onSuggest }) {
  const [suggested, setSuggested] = useState('')
  return (
    <div className="space-y-2 text-sm">
      <ul className="space-y-1 text-[#68645e]" aria-label="Password requirements">
        {passwordRules(password).map(([label, passed]) => (
          <li key={label} className={passed ? 'font-semibold text-green-800' : ''}>{passed ? '✓' : '○'} {label}</li>
        ))}
      </ul>
      <button type="button" className="font-semibold text-[#806342] underline" onClick={() => {
        const value = suggestPassword()
        setSuggested(value)
        onSuggest(value)
      }}>Suggest a strong password</button>
      {suggested && suggested === password && <p className="break-all rounded-lg bg-white p-2 font-mono">{suggested}</p>}
    </div>
  )
}
