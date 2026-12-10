import { initializeApp, getApps, getApp } from 'firebase/app'
import { connectAuthEmulator, getAuth } from 'firebase/auth'
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore'
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check'

// Firebase web config is public by design. Real protection lives in
// firestore.rules (and App Check), never in hiding these values.
const useEmulators = import.meta.env.DEV && import.meta.env.MODE === 'emulator'
const emulatorProject = 'demo-arnite'
const webConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

const config = useEmulators ? {
  apiKey: 'demo-arnite',
  authDomain: '127.0.0.1',
  projectId: emulatorProject,
  appId: '1:123:web:demo',
} : webConfig

export const isConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId)

// UI hint only. The enforced owner UID is the one inside firestore.rules.
export const OWNER_UID = useEmulators ? '' : import.meta.env.VITE_OWNER_UID || ''

let auth = null
let db = null

if (isConfigured) {
  const app = getApps().length ? getApp() : initializeApp(config)
  const siteKey = import.meta.env.VITE_APPCHECK_SITE_KEY
  if (siteKey && !useEmulators) {
    try {
      if (import.meta.env.DEV) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true
      initializeAppCheck(app, { provider: new ReCaptchaV3Provider(siteKey), isTokenAutoRefreshEnabled: true })
    } catch {
      // Already initialised (hot reload). Safe to ignore.
    }
  }
  auth = getAuth(app)
  db = getFirestore(app)
  if (useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
    connectFirestoreEmulator(db, '127.0.0.1', 8080)
  }
}

export { auth, db }
