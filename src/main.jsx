import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import '@fontsource-variable/hanken-grotesk'
import '@fontsource-variable/bricolage-grotesque'
import './index.css'
import './glass.css'
import { applyPreferences, readPreferences } from './preferences'
import { listenForInstall } from './install'
import { listenForGlassFeedback } from './glass-feedback'
import { listenForTouchFeedback } from './touch-feedback'
import App from './App.jsx'
import RenderFailureBoundary, { reportRenderFailure } from './RenderFailureBoundary.js'

applyPreferences(readPreferences())
listenForInstall()
listenForGlassFeedback()
listenForTouchFeedback()
// Never load ad scripts on an account, editor, callback or blog document.
if (location.pathname === '/' && !location.search && readPreferences().ads && navigator.globalPrivacyControl !== true) {
  const ad = document.createElement('script')
  ad.async = true
  ad.crossOrigin = 'anonymous'
  ad.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3910529261266907'
  document.head.appendChild(ad)
}
window.addEventListener('storage', () => applyPreferences(readPreferences()))
const container = document.getElementById('root')
const app = (
  <StrictMode>
    <RenderFailureBoundary><App /></RenderFailureBoundary>
  </StrictMode>
)

// React 19: do not print raw errors or component stacks in browser logs.
const rootOptions = {
  onCaughtError: reportRenderFailure,
  onUncaughtError: reportRenderFailure,
  onRecoverableError: reportRenderFailure,
}
if (container.hasChildNodes()) hydrateRoot(container, app, rootOptions)
else createRoot(container, rootOptions).render(app)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((error) => {
      console.warn('Offline support could not be started.', error)
    })
  })
}
