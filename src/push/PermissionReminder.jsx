import { useState } from 'react'
import Link from '../components/Link'
import { PolicyLinks } from '../auth/PolicyLinks'
import { usePushPermission } from './permission'

const dismissalKey = 'arnite:browser-alert-reminder:dismissed'

export default function PermissionReminder({ reviewPolicy = false }) {
  const permission = usePushPermission()
  const [dismissed, setDismissed] = useState(() => {
    try { return typeof window !== 'undefined' && sessionStorage.getItem(dismissalKey) === '1' }
    catch { return false }
  })
  const showAlerts = !dismissed && (permission === 'default' || permission === 'denied')
  if (!reviewPolicy && !showAlerts) return null
  return (
    <aside aria-label="Arnite permissions" className="border-b border-black/10 bg-[#f7f4ee] px-4 py-2 text-sm leading-5 text-[#242018]">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-1">
        {reviewPolicy ? (
          <p className="py-2">Review the <PolicyLinks /> notices to use your account.{' '}
            <Link href="/account" className="font-semibold underline">Review account policies</Link>
          </p>
        ) : <>
          <p className="py-2">{permission === 'denied'
            ? 'Browser alerts are blocked on this device. You can change this in your browser settings.'
            : 'Want alerts for new posts? Browser notifications are optional.'}</p>
          <Link href="/browser-notifications" className="inline-flex min-h-11 items-center font-semibold underline">Browser alert settings</Link>
          <button type="button" className="min-h-11 px-2 font-medium underline" onClick={() => {
            setDismissed(true)
            try { sessionStorage.setItem(dismissalKey, '1') } catch { /* Optional local preference. */ }
          }}>Not now</button>
        </>}
      </div>
    </aside>
  )
}
