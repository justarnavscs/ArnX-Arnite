import { GoogleAuthProvider, signInWithCredential } from 'firebase/auth'
import { auth } from '../../src/lib/firebase.js'

// The Auth emulator accepts a JSON ID token for Google. This covers the
// app after Google returns a credential without depending on Google's popup.
export async function signInWithEmulatedGoogle(email) {
  const idToken = JSON.stringify({
    sub: email,
    email,
    email_verified: true,
    name: 'Google Member',
  })
  await signInWithCredential(auth, GoogleAuthProvider.credential(idToken))
}
