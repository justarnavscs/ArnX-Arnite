import { useEffect } from 'react'
import { navigate, usePath } from '../lib/route'
import { supabase } from '../lib/supabase'
import AdminPanel from './AdminPanel'
import AuthProvider from './AuthProvider'
import { useAuth } from './authContext'
import { Account, Forgot, LoadError, ResetPassword, SignIn, SignUp } from './pages'
import { Shell } from './ui'

const PUBLIC_PATHS = ['/signin', '/signup', '/forgot']

function Redirect({ to }) {
  useEffect(() => { navigate(to, { replace: true }) }, [to])
  return null
}

function Routes({ path }) {
  const { status, user, role } = useAuth()
  if (status === 'loading') return <Shell><p className="text-sm text-[#68645e]">Loading…</p></Shell>
  if (status === 'out') {
    if (path === '/signup') return <SignUp />
    if (path === '/forgot') return <Forgot />
    if (path === '/signin') return <SignIn />
    return <Redirect to="/signin" />
  }
  if (status === 'error') return <LoadError />
  if (PUBLIC_PATHS.includes(path)) return <Redirect to="/account" />
  return path === '/admin' ? <AdminPanel key={`${user.uid}:${role}`} /> : <Account key={user.uid} />
}

export default function AuthApp() {
  const path = usePath()

  if (!supabase) {
    return (
      <Shell title="Sign-in is unavailable" subtitle="Please try again later." />
    )
  }
  if (path === '/reset') return <ResetPassword />
  return <AuthProvider><Routes path={path} /></AuthProvider>
}
