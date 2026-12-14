const policyLink = 'font-semibold text-[#806342] underline underline-offset-2'

export function PolicyLinks({ separate = false }) {
  const external = separate ? { target: '_blank', rel: 'noopener noreferrer' } : {}
  return (
    <>
      <a className={policyLink} href="/terms" {...external}>Terms of Use</a>
      {' and '}
      <a className={policyLink} href="/privacy" {...external}>Privacy & Data Collection</a>
    </>
  )
}

export function PolicyCheck({ checked, onChange, id }) {
  return (
    <div className="rounded-xl border border-black/15 bg-white p-4 text-sm leading-6">
      <p className="mb-2">Read the <PolicyLinks separate /> notices (open in a new tab).</p>
      <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded py-2 font-semibold">
        <input className="mt-1 size-5 shrink-0 accent-[#806342]" type="checkbox" id={id} checked={checked} onChange={(event) => onChange(event.target.checked)} required />
        I agree to the Terms of Use and acknowledge that I’ve read the Privacy & Data Collection notice.
      </label>
      <p className="mt-2 text-[#68645e]">This does not sign you up for optional newsletters or notifications.</p>
    </div>
  )
}
