const groups = [
  ['An uppercase letter', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  ['A lowercase letter', 'abcdefghijklmnopqrstuvwxyz'],
  ['A number', '0123456789'],
  ['A special character', '!@#$%&*+-=?_'],
]

export function passwordRules(password) {
  return [
    ['At least 12 characters', [...password].length >= 12],
    ['An uppercase letter', /[A-Z]/.test(password)],
    ['A lowercase letter', /[a-z]/.test(password)],
    ['A number', /[0-9]/.test(password)],
    ['A special character', /[^\p{L}\p{N}\s]/u.test(password)],
  ]
}

export function passwordProblem(password) {
  if (new TextEncoder().encode(password).length > 72) return 'Use at most 72 bytes in your password.'
  return passwordRules(password).every(([, satisfied]) => satisfied) ? '' : 'Meet each password requirement.'
}

function pick(characters) {
  const sample = new Uint32Array(1)
  const limit = 2 ** 32 - (2 ** 32 % characters.length)
  do { crypto.getRandomValues(sample) } while (sample[0] >= limit)
  return characters[sample[0] % characters.length]
}

export function suggestPassword() {
  const alphabet = groups.map(([, chars]) => chars).join('')
  let password
  do {
    password = Array.from({ length: 20 }, () => pick(alphabet)).join('')
  } while (passwordProblem(password))
  return password
}
