import { avatarCleanupHandler } from '../server/avatars/cleanup.mjs'
import { avatarRuntimeConfig } from '../server/avatars/config.mjs'

// This route is unavailable unless independently enabled in a genuine Vercel
// production deployment. The scheduled job is intentionally not registered yet.
// A separate cleanup flag allows withdrawal/retirement to continue after the
// photo-reading/upload feature has been disabled.
export default avatarCleanupHandler({
  enabled: process.env.ARNITE_AVATAR_CLEANUP_ENABLED === 'true' &&
    process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production',
  secret: process.env.CRON_SECRET,
  obtainCleanup: async () => {
    // Provider configuration is constructed only after authenticated cron GET.
    if (!avatarRuntimeConfig(process.env,'cleanup')) return null
    const { cleanupProviderFromEnv } = await import('../docs/rollouts/arnite-avatar-provider.mjs')
    return cleanupProviderFromEnv()?.cleanupDaily
  },
})
