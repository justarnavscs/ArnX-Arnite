import { checkServiceHealth } from './check-service-health.mjs'
const result = await checkServiceHealth()
console.log(JSON.stringify(result))
process.exitCode = result.unavailable ? 1 : 0
