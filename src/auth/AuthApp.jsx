import { useEffect } from 'react'
import { navigate, usePath } from '../lib/route'
import { isConfigured } from '../lib/firebase'
import AdminPanel from './AdminPanel'
import AuthProvider from './AuthProvider'
import { useAuth } from './authContext'
import { Account, Forgot, LoadError, SignIn, SignUp, VerifyEmail } from './pages'
import { Shell } from './ui'

const PUBLIC_PATHS = ['/signin', '/signup', '/forgot']

function Redirect({ to }) {
  useEffect(() => { navigate(to, { replace: true }) }, [to])
  return null
}

function Routes({ path }) {
  const { status } = useAuth()

  if (status === 'loading') return <Shell><p className="text-sm text-[#68645e]">Loading…</p></Shell>
  if (status === 'out') {
    if (path === '/signup') return <SignUp />
    if (path === '/forgot') return <Forgot />
    if (path === '/signin') return <SignIn />
    return <Redirect to="/signin" />
  }
  if (status === 'unverified') return <VerifyEmail />
  if (status === 'error') return <LoadError />
  if (PUBLIC_PATHS.includes(path)) return <Redirect to="/account" />
  return path === '/admin' ? <AdminPanel /> : <Account />
}

export default function AuthApp() {
  const path = usePath()

  // These pages are private; keep them out of search results.
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow'
    document.head.appendChild(meta)
    const previousTitle = document.title
    document.title = 'Account | The Studio ArnX'
    return () => { meta.remove(); document.title = previousTitle }
  }, [])

  if (!isConfigured) {
    return (
      <Shell title="Sign-in isn’t set up yet" subtitle="Add the VITE_FIREBASE_* values from .env.example to your environment and rebuild." />
    )
  }
  return <AuthProvider><Routes path={path} /></AuthProvider>
}
