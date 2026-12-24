export function isAuthRateLimited(error) {
  return error?.status === 429 || ['over_email_send_rate_limit', 'over_request_rate_limit'].includes(error?.code)
}

export function isExistingSignup(error) {
  return ['user_already_exists', 'email_exists', 'email_already_confirmed', 'user_banned'].includes(error?.code)
}

export function authMessage(error) {
  if (isAuthRateLimited(error)) return 'Too many attempts. Please wait a few minutes and try again.'
  switch (error?.code) {
    case 'captcha_failed':
      return 'Complete a fresh human verification check and try again.'
    case 'invalid_credentials':
    case 'user_not_found':
      return 'Incorrect email or password.'
    case 'email_not_confirmed':
      return 'Confirm your email address before signing in.'
    case 'email_address_invalid':
      return 'Enter a valid email address.'
    case 'weak_password':
      return 'That password is too weak. Use 12 or more characters with uppercase, lowercase, a number and a symbol.'
    case 'email_address_not_authorized':
      return 'Confirmation email is unavailable for this address. Please try again later.'
    case 'same_password':
      return 'Choose a password different from your current one.'
    default:
      return 'Something went wrong. Please try again.'
  }
}


// GoTrue can return user_banned before validating the password or email OTP.
// These branches must not expose separate account-existence/status messages.
export function signInMessage(error) {
  if (['invalid_credentials', 'user_not_found', 'user_banned'].includes(error?.code)) {
    return 'Unable to log in. Check your email and password. Account access may also be restricted; resetting a password does not lift a ban or suspension.'
  }
  return authMessage(error)
}

export function isMaskedRecoveryRequest(error) {
  return ['user_not_found', 'user_banned'].includes(error?.code)
}

export const recoveryRequestNotice = 'If the address is eligible for recovery, a reset email may arrive. Check your spam folder too. Password reset does not lift a ban or suspension.'
export const recoveryVerificationNotice = 'This reset code or link could not be verified, or account access may be restricted. A new password will not lift a ban or suspension.'
export const authenticatedRestrictionNotice = 'This account’s access is restricted. Resetting its password cannot remove a ban or suspension. Contact the site administrator if you believe this is incorrect.'
