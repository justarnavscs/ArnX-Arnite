// Maps Firebase error codes to user-facing text. Sign-in failures are
// deliberately vague so the form never reveals which emails are registered.
export function authMessage(error) {
  switch (error?.code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password.'
    case 'auth/invalid-email':
      return 'Enter a valid email address.'
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.'
    case 'auth/weak-password':
    case 'auth/password-does-not-meet-requirements':
      return 'That password is too weak. Use at least 10 characters.'
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes and try again.'
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.'
    case 'auth/user-disabled':
      return 'This account has been disabled.'
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists for this email using a different sign-in method.'
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups and try again.'
    case 'auth/unauthorized-domain':
      return 'This domain is not authorised for sign-in yet.'
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return ''
    default:
      return 'Something went wrong. Please try again.'
  }
}
