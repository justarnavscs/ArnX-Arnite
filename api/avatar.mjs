import { avatarHandler } from '../server/avatars/handler.mjs'

// Keep the public route fail-closed until the private R2 adapter, database
// migration, cleanup job and policy review in docs/rollouts/arnite-avatars.md pass.
// No existing profile/homepage request calls this route.
export default avatarHandler()
