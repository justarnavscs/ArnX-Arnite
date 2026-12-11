export function authMessage(error) {
  switch (error?.code) {
    case 'invalid_credentials':
    case 'user_not_found':
      return 'Incorrect email or password.'
    case 'email_not_confirmed':
      return 'Confirm your email address before signing in.'
    case 'email_address_invalid':
      return 'Enter a valid email address.'
    case 'weak_password':
      return 'That password is too weak. Use at least 10 characters.'
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many attempts. Please wait a few minutes and try again.'
    case 'same_password':
      return 'Choose a password different from your current one.'
    default:
      return 'Something went wrong. Please try again.'
  }
}
