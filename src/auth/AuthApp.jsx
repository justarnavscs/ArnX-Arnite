import { useEffect, useState } from 'react'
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
  const { status, user, role } = useAuth()
  const [registering, setRegistering] = useState(false)
  const [verificationSentTo, setVerificationSentTo] = useState(null)

  if (path === '/signup' && (registering || status === 'out')) {
    return <SignUp onRegistering={setRegistering} onVerificationSent={setVerificationSentTo} />
  }

  if (status === 'loading') return <Shell><p className="text-sm text-[#68645e]">Loading…</p></Shell>
  if (status === 'out') {
    if (path === '/forgot') return <Forgot />
    if (path === '/signin') return <SignIn />
    return <Redirect to="/signin" />
  }
  if (status === 'unverified') return <VerifyEmail key={user.uid} initiallySent={verificationSentTo === user.uid} />
  if (status === 'error') return <LoadError />
  if (PUBLIC_PATHS.includes(path)) return <Redirect to="/account" />
  return path === '/admin' ? <AdminPanel key={`${user.uid}:${role}`} /> : <Account key={user.uid} />
}

export default function AuthApp() {
  const path = usePath()

  if (!isConfigured) {
    return (
      <Shell title="Sign-in is unavailable" subtitle="Please try again later." />
    )
  }
  return <AuthProvider><Routes path={path} /></AuthProvider>
}
