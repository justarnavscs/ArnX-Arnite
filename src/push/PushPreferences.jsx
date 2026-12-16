import { useEffect, useState } from 'react'
import { Alert, Button, Shell } from '../auth/ui'
import Link from '../components/Link'
import { usePushPermission } from './permission'
import { pushAction, pushConfig, webPushSupported } from './api'

export default function PushPreferences({ canEnable }) {
  const permission = usePushPermission()
  const [state, setState] = useState({ loading: true })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      if (!webPushSupported()) { if (!controller.signal.aborted) setState({ supported: false }); return }
      try {
        const config = await pushConfig(controller.signal)
        const deadline = AbortSignal.timeout(6000)
        const registration = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })),
        ])
        const subscription = await registration.pushManager.getSubscription()
        const status = subscription && config.manageable ? await pushAction('status', { endpoint: subscription.endpoint }).catch(() => null) : null
        if (!controller.signal.aborted) setState({ supported: true, config, registration, subscription, active: Boolean(status?.active) })
      } catch { if (!controller.signal.aborted) setState({ supported: true, failed: true }) }
    }
    void load()
    return () => controller.abort()
  }, [])

  async function enable() {
    if (busy || !canEnable || !state.config?.enabled || !state.registration) return
    setBusy(true)
    setError('')
    setNotice('')
    let subscription = state.subscription
    try {
      const choice = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
      if (choice !== 'granted') { setNotice('Notifications were not enabled. You can change permissions in your browser settings.'); return }
      if (!subscription) {
        const key = Uint8Array.from(atob(state.config.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (character) => character.charCodeAt(0))
        subscription = await state.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      }
      const saved = await pushAction('add', { subscription: subscription.toJSON() })
      if (!saved.active) throw new Error('The server did not activate this subscription.')
      setState((current) => ({ ...current, subscription, active: true }))
      setNotice('Browser notifications are on for this device.')
    } catch (reason) {
      if (!state.subscription && subscription) await subscription.unsubscribe().catch(() => false)
      setError(reason instanceof Error ? reason.message : 'Couldn’t enable browser notifications.')
    } finally { setBusy(false) }
  }

  async function disable() {
    if (busy || !state.subscription) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const removed = state.config?.manageable && await pushAction('remove', { endpoint: state.subscription.endpoint })
        .then(() => true, () => false)
      const withdrawn = await state.subscription.unsubscribe()
      if (!withdrawn && await state.registration.pushManager.getSubscription()) {
        if (removed) setState((current) => ({ ...current, active: false }))
        throw new Error('The browser didn’t remove its subscription. You can turn off notifications in your browser settings.')
      }
      setState((current) => ({ ...current, subscription: null, active: false }))
      setNotice(removed ? 'Browser notifications are off for this device.'
        : 'This browser was unsubscribed. Arnite couldn’t confirm removing its server record.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t remove this subscription.')
    } finally { setBusy(false) }
  }

  return (
    <Shell title="Browser notifications" subtitle="Optional alerts for new articles and studio updates. Separate from email, on this browser only.">
      <div className="space-y-4">
        <p className="text-sm leading-6">When you turn alerts on, Arnite stores a browser routing address and browser-generated push keys with your account so the browser can receive the alerts. Turning alerts off removes this browser from the list. You can also revoke permission in your browser settings.</p>
        <Alert>{error}</Alert><Alert kind="info">{notice}</Alert>
        {state.loading && <p role="status">Checking this browser…</p>}
        {state.supported === false && <p>This browser doesn’t support web push here. On an iPhone or iPad, add Arnite to the Home Screen and open it there.</p>}
        {state.failed && <p>Couldn’t load browser notifications. Refresh the page. You can still use your browser settings to turn notifications off.</p>}
        {state.config && !state.config.enabled && <p>Browser notifications aren’t available to enable yet.</p>}
        {!canEnable && <p className="text-sm"><Link className="font-semibold underline" href="/account">Review account policies to turn on alerts</Link>. You can still turn them off.</p>}
        {state.supported && permission === 'denied' && <p role="status">Notifications are blocked. On Android Chrome, open Site controls → Permissions → Notifications and allow Arnite, then return here.</p>}
        {canEnable && state.config?.enabled && !state.active && permission !== 'denied' && <Button busy={busy} onClick={enable}>Turn on browser notifications</Button>}
        {state.active && permission === 'granted' && <p>Browser notifications are on for this device.</p>}
        {state.subscription && <Button variant="secondary" busy={busy} onClick={disable}>Turn off browser notifications</Button>}
        <Link className="inline-block font-semibold underline" href="/account">Back to your account</Link>
      </div>
    </Shell>
  )
}
