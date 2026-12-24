import { useRef, useState } from 'react'
import Link from '../components/Link'
import { supabase } from '../lib/supabase'

const BUTTON = 'inline-flex min-h-11 items-center justify-center rounded-full border border-black/15 bg-white px-4 text-sm font-bold transition-transform motion-safe:active:scale-[.97] disabled:opacity-50'
const field = 'min-h-11 min-w-0 w-full rounded-xl border border-black/15 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-[#806342]'

export default function NetworkControls() {
  const [snapshot, setSnapshot] = useState(null)
  const [ip, setIp] = useState('')
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const inFlight = useRef(false)
  async function submit(input) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setMessage('')
    setPending(null)
    try {
      const session = await supabase.auth.getSession()
      const token = session.data?.session?.access_token
      if (!token || session.error) throw new Error('Sign in again to continue.')
      const response = await fetch('/api/network-ip', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(input), cache: 'no-store', credentials: 'same-origin',
        signal: AbortSignal.timeout(12000),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Request was not confirmed.')
      if (!Number.isSafeInteger(result.version) || !Array.isArray(result.rules)) throw new Error('Invalid firewall response.')
      setSnapshot({ version: result.version, rules: result.rules })
      if (input.action === 'change') setMessage('Firewall change verified.')
      setIp('')
    } catch (error) {
      setSnapshot(null)
      setMessage(error?.name === 'TimeoutError' ? 'Result not confirmed. Reload and reconcile before retrying.' : error.message || 'Network control could not be verified.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  function prepare(operation, rule) {
    if (!snapshot || busy) return
    setPending({ action: 'change', operation, version: snapshot.version, ip: rule.ip,
      ...(rule.id ? { id: rule.id } : {}) })
  }
  return <section aria-labelledby="network-blocks" className="mt-8 rounded-2xl border border-black/10 bg-white p-4 sm:p-5">
    <p className="text-xs font-bold uppercase tracking-[.14em] text-[#806342]">External security</p>
    <h2 id="network-blocks" className="mt-1 text-lg font-black">Network blocks</h2>
    <p className="mt-2 max-w-prose text-sm leading-6">
      Observe a single IP first, then verify its traffic before blocking. An address may be shared by several people.
      For problems with one account, use account moderation instead. Network changes require fresh authenticator verification.
    </p>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button className={BUTTON} type="button" disabled={busy} onClick={() => submit({ action: 'list' })}>
        {busy ? 'Checking…' : snapshot ? 'Refresh network rules' : 'Check network connection'}
      </button>
      <Link href="/account" className="text-sm font-bold underline text-[#806342]">Authenticator settings</Link>
    </div>
    {message && <p role="status" className="mt-3 break-words text-sm leading-6">{message}</p>}
    {snapshot && <div className="mt-4 space-y-3">
      <form onSubmit={event => { event.preventDefault(); prepare('observe', { ip: ip.trim() }) }} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="min-w-0 flex-1 text-sm font-semibold">Single IP address
          <input className={field} value={ip} onChange={e => setIp(e.target.value)} required maxLength={64} disabled={busy} autoComplete="off" spellCheck={false} />
        </label>
        <button type="submit" className={BUTTON} disabled={busy || !ip.trim()}>Observe</button>
      </form>
      {snapshot.rules.length === 0 && <p className="text-sm">No Arnite-managed network rules.</p>}
      {snapshot.rules.map(rule => <div key={rule.id} className="rounded-xl border border-black/10 p-3">
        <p className="break-all font-mono text-sm">{rule.ip}</p>
        <p className="mt-1 text-sm">{rule.action === 'log' ? 'Observing traffic' : 'Blocked'}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {rule.action === 'log' && <button type="button" className={BUTTON} disabled={busy} onClick={() => prepare('block', rule)}>Review block</button>}
          <button type="button" className={BUTTON} disabled={busy} onClick={() => prepare('unblock', rule)}>Remove rule</button>
        </div>
      </div>)}
      {pending && <div role="group" aria-label="Confirm network change" className="rounded-xl border border-[#806342]/30 bg-[#f7f3ed] p-4">
        <p className="break-all font-semibold">{pending.operation === 'observe' ? 'Observe' : pending.operation === 'block' ? 'Block' : 'Remove rule for'} {pending.ip}</p>
        <p className="mt-2 text-sm leading-6">Only this IP on www.arnite.me will be affected. A block is rejected if prior traffic has not been reviewed and your recovery network is not protected.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={BUTTON} type="button" disabled={busy} onClick={() => submit({ ...pending, requestId: crypto.randomUUID() })}>Confirm change</button>
          <button className={BUTTON} type="button" onClick={() => setPending(null)}>Cancel</button>
        </div>
      </div>}
    </div>}
    <details className="mt-4 text-sm">
      <summary className="font-semibold cursor-pointer">Independent emergency recovery</summary>
      <p className="mt-2 leading-6">If Arnite is unreachable or the network connection is not ready, manage the firewall separately using the hosting provider.</p>
      <a className="mt-2 inline-flex min-h-11 items-center underline font-bold text-[#806342]" href="https://vercel.com/justarnavscs-projects/arnite/firewall/rules" target="_blank" rel="noopener noreferrer">Emergency firewall access <span className="sr-only">(opens in a new tab)</span></a>
    </details>
  </section>
}
