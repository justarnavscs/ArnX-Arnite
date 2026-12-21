import { createDeletionHandler } from '../server/account-deletion.mjs'

// No live auth provider, service credential, ingress limiter, or flag yet.
// Deploying this shell alone cannot read a session, issue a code or erase data.
export default createDeletionHandler()
