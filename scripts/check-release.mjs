import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { loadEnv } from 'vite'
import { execFileSync } from 'node:child_process'
import { senderStatus } from '../server/newsletter/readiness.mjs'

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

if (process.env.VERCEL_ENV === 'preview') {
  for (const step of ['lint', 'test:server', 'test:newsletter']) {
    execFileSync('npm', ['run', step], { stdio: 'inherit' })
  }
}

// A failed status check must never block a fix or reveal provider payloads.
if (process.env.VERCEL_ENV === 'production') {
  console.log('Resend sender check', await senderStatus(process.env))
  if (env.VITE_SUPABASE_URL?.replace(/\/$/, '') === 'https://qitdgnsojjjlbjnhmxif.supabase.co' && key.startsWith('sb_publishable_')) {
    try {
      const response = await fetch(new URL('/auth/v1/settings', env.VITE_SUPABASE_URL), {
        headers: { apikey: key }, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw new Error()
      const { external } = await response.json()
      console.log('OAuth enabled', 'Google', external?.google === true, 'GitHub', external?.github === true)
    } catch { console.log('OAuth status unavailable') }
  }
}
