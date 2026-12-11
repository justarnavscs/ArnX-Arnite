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
      return 'That password is too weak. Use 12 or more characters with uppercase, lowercase, a number and a symbol.'
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many attempts. Please wait a few minutes and try again.'
    case 'email_address_not_authorized':
      return 'Confirmation email is unavailable for this address. Please try again later.'
    case 'same_password':
      return 'Choose a password different from your current one.'
    default:
      return 'Something went wrong. Please try again.'
  }
}
