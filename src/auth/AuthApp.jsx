import { lazy, Suspense, useEffect, useState } from 'react'
import { isBlogPath, navigate, usePath } from '../lib/route'
import { supabase } from '../lib/supabase'
import AccountAgreement from './AccountAgreement'
import AuthProvider from './AuthProvider'
import VerifyEmail from './VerifyEmail'
import { useAuth } from './authContext'
import { canPublishBlog, canWriteBlog, isCoowner, isManagingDirector } from './roles'
import { Account, Forgot, LoadError, ResetPassword, SignIn, SignUp } from './pages'
import { NewsletterPreferences } from '../newsletter/Newsletter'
import { Shell } from './ui'
import PermissionReminder from '../push/PermissionReminder'
import { StaffIdleGate } from './StaffIdleSession'
import { isIdleStaffRole } from './staff-idle.js'

const AdminPanel = lazy(() => import('./AdminPanel'))
const OwnerSigninGate = lazy(() => import('./OwnerSigninGate'))
const Blog = lazy(() => import('../blog/Blog'))
const BlogEditor = lazy(() => import('../blog/BlogEditor'))
const NewsletterAdmin = lazy(() => import('../newsletter/NewsletterAdmin'))
const SiteEditor = lazy(() => import('../editor/SiteEditor'))
const PushPreferences = lazy(() => import('../push/PushPreferences'))
const PushEditor = lazy(() => import('../push/PushEditor'))
const ActiveDevices = lazy(() => import('./ActiveDevices'))
const AccountActivity = lazy(() => import('./SecurityActivity'))

const PUBLIC_PATHS = ['/signin', '/signup', '/forgot', '/verify']

function Redirect({ to }) {
  useEffect(() => { navigate(to, { replace: true }) }, [to])
  return null
}

function SignInWithIdleNotice({ idleExpired, clearNotice }) {
  const [show] = useState(idleExpired)
  useEffect(() => { if (show) clearNotice(false) }, [clearNotice, show])
  return <SignIn idleExpired={show} />
}

function Routes({ path }) {
  const { status, user, role, acknowledged } = useAuth()
  const [idleExpired, setIdleExpired] = useState(false)
  if (isBlogPath(path)) return (
    <Suspense fallback={document.getElementById('public-reading') ? null : <Shell title="Blog"><p role="status">Loading articles…</p></Shell>}>
      {(status === 'out' || status === 'ready') && <PermissionReminder reviewPolicy={Boolean(user && !acknowledged)} />}
      <Blog key={path} id={path.split('/')[2]} />
    </Suspense>
  )
  if (status === 'loading') return <Shell><p className="text-sm text-[#68645e]">Loading…</p></Shell>
  if (status === 'out') {
    if (path === '/browser-notifications') return (
      <Shell title="Browser notifications" subtitle="Optional alerts for published articles and studio updates.">
        <p className="mb-4">Sign in to opt in on this browser. You can read the public blog without enabling alerts.</p>
        <a className="font-semibold underline" href="/signin">Sign in</a>
      </Shell>
    )
    if (path === '/verify') return <VerifyEmail />
    if (path === '/signup') return <SignUp />
    if (path === '/forgot') return <Forgot />
    if (path === '/signin') return <SignInWithIdleNotice idleExpired={idleExpired} clearNotice={setIdleExpired} />
    return <Redirect to="/signin" />
  }
  if (status === 'error') return <LoadError />
  if (status === 'owner-entry') return <Suspense fallback={<Shell title="Verify your Owner sign-in">Loading…</Shell>}><OwnerSigninGate key={user.id} userId={user.id} /></Suspense>
  if (PUBLIC_PATHS.includes(path) && path !== '/forgot') return <Redirect to="/account" />
  const workspace = <PrivateWorkspace path={path} user={user} role={role} acknowledged={acknowledged} />
  return isIdleStaffRole(role)
    ? <StaffIdleGate key={user.id} userId={user.id} onExpired={setIdleExpired}>{workspace}</StaffIdleGate>
    : workspace
}

function PrivateWorkspace({ path, user, role, acknowledged }) {
  if (path === '/browser-notifications') return <Suspense fallback={<Shell title="Browser notifications">Loading…</Shell>}><PushPreferences key={user.id} canEnable={acknowledged} /></Suspense>
  if (!acknowledged) return <AccountAgreement key={user.id} />
  if (path === '/forgot') return <Forgot key={user.id} initialEmail={user.email || ''} fromAccount />
  if (path === '/active-devices') return <Suspense fallback={<Shell title="Active devices">Loading…</Shell>}><ActiveDevices key={user.id} userId={user.id} /></Suspense>
  if (path === '/account-activity') return <Suspense fallback={<Shell title="Security activity">Loading…</Shell>}><AccountActivity key={user.id} userId={user.id} /></Suspense>
  if (path === '/newsletter-admin') {
    if (role !== 'owner') return <Shell title="Not authorised" subtitle="Only the site owner can send email updates." />
    return <Suspense fallback={<Shell title="Email campaigns">Loading…</Shell>}><NewsletterAdmin key={user.id} /></Suspense>
  }
  if (path === '/push-editor') {
    if (role !== 'owner') return <Shell title="Not authorised" subtitle="Only the site owner can send browser notifications." />
    return <Suspense fallback={<Shell title="Browser notification sender">Loading…</Shell>}><PushEditor key={user.id} /></Suspense>
  }
  if (path === '/site-editor') {
    if (role !== 'owner' && !isCoowner(role) && !isManagingDirector(role)) return <Shell title="Not authorised" subtitle="Only authorised homepage editors can edit homepage drafts." />
    return <Suspense fallback={<Shell title="Visual site editor">Loading…</Shell>}><SiteEditor key={user.id} canPublish={role === 'owner'} accountBack={isManagingDirector(role)} /></Suspense>
  }
  if (path === '/editor') {
    if (!canWriteBlog(role)) return <Shell title="Not authorised" subtitle="Blog drafts are only available to writers, admins and the owner." />
    return <Suspense fallback={<Shell title="Blog editor">Loading…</Shell>}><BlogEditor key={`${user.id}:${role}`} canPublish={canPublishBlog(role)} accountBack={isManagingDirector(role)} /></Suspense>
  }
  return path === '/admin'
    ? <Suspense fallback={<Shell title="Admin panel"><p role="status">Loading admin workspace…</p></Shell>}><AdminPanel key={`${user.id}:${role}`} /></Suspense>
    : <><PermissionReminder /><Account key={user.id} /></>
}

export default function AuthApp() {
  const path = usePath()

  if (path === '/notifications') return <NewsletterPreferences />
  if (!supabase) {
    return (
      <Shell title="Sign-in is unavailable" subtitle="Please try again later." />
    )
  }
  if (path === '/reset') return <ResetPassword />
  return <AuthProvider><Routes path={path} /></AuthProvider>
}
