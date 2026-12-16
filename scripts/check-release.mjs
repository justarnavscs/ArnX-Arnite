import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { loadEnv } from 'vite'

const env = loadEnv('production', process.cwd(), 'VITE_')
const key = env.VITE_SUPABASE_PUBLISHABLE_KEY || ''
const role = () => {
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role }
  catch { return null }
}
if (key.startsWith('sb_secret_') || role() === 'service_role' ||
    Object.keys(env).some(name => /SECRET|PRIVATE_KEY|SERVICE_ROLE|PASSWORD|ACCESS_TOKEN/.test(name))) {
  throw new Error('A private credential was configured for the browser. Remove it and rotate it before deployment.')
}
const pkg = await readFile('public/downloads/Arnite.apk')
const hash = createHash('sha256').update(pkg).digest('hex')
if ((await readFile('public/downloads/Arnite.apk.sha256', 'utf8')).trim() !== hash + '  Arnite.apk') {
  throw new Error('APK checksum mismatch')
}
const [link] = JSON.parse(await readFile('public/.well-known/assetlinks.json', 'utf8'))
if (link.target.package_name !== 'me.arnite.studio' ||
    !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(link.target.sha256_cert_fingerprints[0])) {
  throw new Error('Android association missing')
}
