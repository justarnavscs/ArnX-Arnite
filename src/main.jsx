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
    <App />
  </StrictMode>
)

if (location.pathname === '/admin/drive-picker') {
  // Full document boundary with narrowly scoped Picker headers; never SPA-navigate into/out of it.
  const root = createRoot(container)
  if (import.meta.env.VITE_ARNITE_DRIVE_PICKER_UI === 'true') {
    import('./admin/DrivePickerPage.jsx').then(({default: Page}) => root.render(<StrictMode><Page/></StrictMode>))
      .catch(() => root.render(<p role="status">Folder selection unavailable. <a href="/admin">Return to admin</a></p>))
  } else root.render(<p role="status">Folder selection is disabled. <a href="/admin">Return to admin</a></p>)
} else if (container.hasChildNodes()) hydrateRoot(container, app)
else createRoot(container).render(app)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch((error) => {
      console.warn('Offline support could not be started.', error)
    })
  })
}
