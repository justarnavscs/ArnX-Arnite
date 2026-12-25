const notices = {
  loading: 'Complete the Cloudflare security check to continue.',
  retrying: 'Security check interrupted. Retrying once…',
  ready: 'Security check complete.',
  expired: 'The security check expired. Start a new check.',
  timeout: 'The security check timed out. Try again.',
  network: 'The security check could not load. Check your internet connection and try again.',
  clock: 'Check that your device date and time are set automatically, then reload.',
  configuration: 'The security check is not configured correctly for this site. Please try again later or contact Arnite.',
  unsupported: 'This browser cannot run the security check. Update your browser and try again.',
  challenge: 'Verification did not complete. Try the security check again.',
  error: 'The security check could not complete. Try again.',
}

export function AuthCaptcha({ enabled, status, containerRef, onReset, busy = false }) {
  if (!enabled) return null
  return <div className="space-y-2" aria-label="Security check">
    <p className="text-sm font-semibold">Human verification</p>
    <div ref={containerRef} className="min-h-[65px] w-full" />
    <p className="text-sm text-[#68645e]" role="status">{notices[status] ?? notices.error}</p>
    {!(status === 'loading' || status === 'ready' || status === 'retrying') &&
      <button type="button" disabled={busy} onClick={onReset} className="min-h-11 text-sm font-semibold underline">Try security check again</button>}
    <p className="text-xs text-[#68645e]">Cloudflare processes this check for abuse prevention.</p>
  </div>
}
