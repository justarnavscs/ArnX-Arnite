import { avatarHandler } from './handler.mjs'
import { avatarRuntimeConfig } from './config.mjs'

// No Sharp/Blob/Auth provider loading at all on the default disabled route.
// Static SDK setup is not authorization: the existing handler verifies exact
// Origin and live Auth user/session before any database or storage operation.
const inactive = avatarHandler()
export function avatarRoute(env = process.env, loadProvider = () => import('../../docs/rollouts/arnite-avatar-provider.mjs')) {
  return async (req,res) => {
    if (req.method !== 'POST' || !avatarRuntimeConfig(env,'operation')) return inactive(req,res)
    let provider
    try {
      const module = await loadProvider()
      provider = module.providerFromEnv(env)
    } catch { return inactive(req,res) }
    return avatarHandler(provider || undefined)(req,res)
  }
}
