import { lazy, Suspense, useEffect, useState } from 'react'
import Settings from './Settings'
import Portfolio from './Portfolio'
import PermissionReminder from './push/PermissionReminder'
import { isAndroidApp } from './lib/android'
import { AndroidBrowserHandoff, AndroidChrome } from './components/AndroidChrome'
import { isAuthPath, isBlogPath, usePath } from './lib/route'
import { loadAndroidPublicContent, loadPublicContent } from './editor/public-content'

const AndroidBlog = lazy(() => import('./blog/AndroidBlog'))
const AuthApp = lazy(() => import('./auth/AuthApp'))

const accountTitles = Object.freeze({
  "settings": "Settings",
  "install": "Install Arnite",
  "signin": "Log in",
  "signup": "Create an account",
  "verify": "Verify your email",
  "forgot": "Reset password request",
  "reset": "Set a new password",
  "account": "Your account",
  "account-activity": "Security activity",
  "admin": "Admin",
  "editor": "Blog editor",
  "site-editor": "Site editor",
  "notifications": "Email updates",
  "newsletter-admin": "Newsletter sender",
  "browser-notifications": "Browser notifications",
  "push-editor": "Browser notification sender"
}
)

function PublicPortfolio() {
  const [content, setContent] = useState({})
  useEffect(() => {
    const controller = new AbortController()
    if (isAndroidApp) {
      void loadAndroidPublicContent(controller.signal, (next) => {
        if (!controller.signal.aborted) setContent(next)
      })
      return () => controller.abort()
    }
    void loadPublicContent(controller.signal).then((next) => {
      if (!controller.signal.aborted) setContent(next)
    })
    return () => controller.abort()
  }, [])
  return <>{!isAndroidApp && <PermissionReminder />}<Portfolio content={content} /></>
}

export default function App() {
  const path = usePath()
  useEffect(() => {
    const label = Object.hasOwn(accountTitles, path.slice(1)) ? accountTitles[path.slice(1)] : null
    if (!label) return
    const previous = document.title
    const title = `${label} | Arnite`
    document.title = title
    return () => { if (document.title === title) document.title = previous }
  }, [path])
  if (isAndroidApp) {
    const local = path === '/settings' || path === '/install'
      ? <Settings install={path === '/install'} />
      : isBlogPath(path)
        ? <Suspense fallback={<p role="status">Loading blog…</p>}><AndroidBlog key={path} id={path.split('/')[2]} /></Suspense>
        : isAuthPath(path) ? <AndroidBrowserHandoff path={path}/> : <PublicPortfolio />
    return <AndroidChrome path={path}>{local}</AndroidChrome>
  }
  if (path === '/settings' || path === '/install') return <Settings install={path === '/install'} />
  if (isAuthPath(path)) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#f5f3ef]" />}>
        <AuthApp />
      </Suspense>
    )
  }
  return <PublicPortfolio />
}
