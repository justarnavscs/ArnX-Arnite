import { loadTokens, inspect, provision, LIMIT } from './guard.mjs'
import { makeServer } from './server.mjs'

const [command, registry, boundary] = process.argv.slice(2)
try {
  if (command === 'init' && registry && boundary) {
    provision(registry, boundary)
    console.log('Created a private registry and three marker files.')
  } else if (command === 'serve' && registry) {
    const server = makeServer({ tokens: loadTokens(registry), secret: process.env.HONEYTOKENS_SECRET })
    server.on('error', () => { console.error('ArnX guard could not listen.'); process.exitCode = 1 })
    server.listen(8000, '127.0.0.1', () => console.log('ArnX guard is listening on loopback.'))
    process.once('SIGTERM', () => server.close())
  } else if (command === 'check' && registry) {
    const tokens = loadTokens(registry)
    const chunks = []
    let length = 0
    for await (const chunk of process.stdin) {
      length += chunk.length
      if (length > LIMIT) throw Error('Oversized input')
      chunks.push(chunk)
    }
    const result = inspect(Buffer.concat(chunks, length), tokens)
    console.log(JSON.stringify(result))
    process.exitCode = result.action === 'allow' ? 0 : 2
  } else {
    console.error('Usage: node cli.mjs init REGISTRY BOUNDARY | serve REGISTRY | check REGISTRY < frame.json')
    process.exitCode = 1
  }
} catch {
  console.error('Guard failed. Check private paths, permissions and configuration. Do not forward the request.')
  process.exitCode = 1
}
