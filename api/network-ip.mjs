import { networkIpWorkflow } from '../server/network-ip-workflow.mjs'

// This endpoint intentionally cannot be activated by environment variables alone.
// No provider or ledger is connected. Do not substitute a broad Vercel personal token.
export function networkIpHandler(dependencies) {
  const handle = networkIpWorkflow(dependencies)
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    const result = await handle(req)
    if (result.status === 405) res.setHeader('Allow', 'POST')
    res.status(result.status).json(result.body)
  }
}

export default networkIpHandler()
