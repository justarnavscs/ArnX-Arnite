import { initializeApp, getApps, getApp } from 'firebase/app'
import { getAuth } from 'firebase/auth'
import { getFirestore } from 'firebase/firestore'
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check'

// Firebase web config is public by design. Real protection lives in
// firestore.rules (and App Check), never in hiding these values.
const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

export const isConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId)

// UI hint only. The enforced owner UID is the one inside firestore.rules.
export const OWNER_UID = import.meta.env.VITE_OWNER_UID || ''

let auth = null
let db = null

if (isConfigured) {
  const app = getApps().length ? getApp() : initializeApp(config)
  const siteKey = import.meta.env.VITE_APPCHECK_SITE_KEY
  if (siteKey) {
    try {
      if (import.meta.env.DEV) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true
      initializeAppCheck(app, { provider: new ReCaptchaV3Provider(siteKey), isTokenAutoRefreshEnabled: true })
    } catch {
      // Already initialised (hot reload). Safe to ignore.
    }
  }
  auth = getAuth(app)
  db = getFirestore(app)
}

export { auth, db }
