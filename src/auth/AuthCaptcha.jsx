export function AuthCaptcha({ captcha, busy = false }) {
  if (!captcha.enabled) return null
  return <div className="space-y-2" aria-label="Security check">
    <p className="text-sm font-semibold">Human verification</p>
    <div ref={captcha.container} className="min-h-[65px] w-full" />
    <p className="text-sm text-[#68645e]" role="status">{{
      loading: 'Complete the Cloudflare security check to continue.',
      ready: 'Security check complete.',
      expired: 'The security check expired. Start a new check.',
      error: 'The security check could not load. Try again or use an available sign-in provider.',
    }[captcha.status]}</p>
    {(captcha.status === 'expired' || captcha.status === 'error') &&
      <button type="button" disabled={busy} onClick={captcha.reset} className="min-h-11 text-sm font-semibold underline">Try security check again</button>}
    <p className="text-xs text-[#68645e]">Cloudflare processes this check for abuse prevention.</p>
  </div>
}
