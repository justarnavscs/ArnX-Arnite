// Reserved canonical OAuth callback. Deliberately disabled in every environment;
// do not remove the hard stop until durable custody and hosted proofs are approved.
// The handler must not read request URLs, code/state parameters, cookies, env,
// or provider credentials when disabled.
export default function handler(_request, response) {
  response.setHeader('Cache-Control', 'private, no-store, max-age=0')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  response.statusCode = 404
  response.end('{"error":"Unavailable"}')
}
