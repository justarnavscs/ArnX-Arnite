import { lazy, Suspense, useEffect, useState } from 'react'
import Settings from './Settings'
import Portfolio from './Portfolio'
import PermissionReminder from './push/PermissionReminder'
import { isAuthPath, usePath } from './lib/route'
import { loadPublicContent } from './editor/public-content'

const AuthApp = lazy(() => import('./auth/AuthApp'))

function PublicPortfolio() {
  const [content, setContent] = useState({})
  useEffect(() => {
    const controller = new AbortController()
    void loadPublicContent(controller.signal).then((next) => {
      if (!controller.signal.aborted) setContent(next)
    })
    return () => controller.abort()
  }, [])
  return <><PermissionReminder /><Portfolio content={content} /></>
}

export default function App() {
  const path = usePath()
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
