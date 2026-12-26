import { avatarHandler, avatarPilotReporter } from './handler.mjs'
import { avatarRuntimeConfig } from './config.mjs'

// No Sharp/Blob/Auth provider loading at all on the default disabled route.
// Static SDK setup is not authorization: the existing handler verifies exact
// Origin and live Auth user/session before any database or storage operation.
const inactive = avatarHandler()
export function avatarRoute(env = process.env, loadProvider = () => import('../../docs/rollouts/arnite-avatar-provider.mjs')) {
  return async (req,res) => {
    if (req.method !== 'POST') return inactive(req,res)
    const config = avatarRuntimeConfig(env,'operation')
    if (!config) return inactive(req,res)
    const report = avatarPilotReporter(config.stageActor)
    let provider
    try {
      const module = await loadProvider()
      provider = module.providerFromEnv(env)
    } catch { report('provider-unavailable'); return inactive(req,res) }
    if (!provider) report('provider-unavailable')
    if (provider && config.stageActor) {
      const onlineIdentity = provider.identity
      if (typeof onlineIdentity !== 'function') return inactive(req,res)
      provider = {...provider, report, identity:async token=>{
        const principal=await onlineIdentity(token)
        return principal?.actor===config.stageActor ? principal : null
      }}
    }
    return avatarHandler(provider || undefined)(req,res)
  }
}
