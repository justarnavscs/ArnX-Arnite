import { lazy, Suspense, useEffect, useState } from 'react'
import Settings from './Settings'
import Portfolio from './Portfolio'
import PermissionReminder from './push/PermissionReminder'
import { isAndroidApp } from './lib/android'
import { isAuthPath, isBlogPath, usePath } from './lib/route'
import { loadAndroidPublicContent, loadPublicContent } from './editor/public-content'

const AndroidBlog = lazy(() => import('./blog/AndroidBlog'))
const AuthApp = lazy(() => import('./auth/AuthApp'))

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
  if (path === '/settings' || path === '/install') return <Settings install={path === '/install'} />
  if (isAndroidApp && isBlogPath(path)) return <Suspense fallback={<p>Loading blog…</p>}><AndroidBlog key={path} id={path.split('/')[2]} /></Suspense>
  if (isAuthPath(path)) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#f5f3ef]" />}>
        <AuthApp />
      </Suspense>
    )
  }
  return <PublicPortfolio />
}
