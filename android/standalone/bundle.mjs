import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

const output = resolve('dist-android/site')
if (process.env.VITE_SUPABASE_URL !== 'https://qitdgnsojjjlbjnhmxif.supabase.co' ||
    !process.env.VITE_SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_')) {
  throw new Error('Set the Arnite public project URL and publishable key.')
}
if (Object.keys(process.env).some(name => /^VITE_.*(SECRET|PRIVATE_KEY|PASSWORD|SERVICE_ROLE|ACCESS_TOKEN)/.test(name))) {
  throw new Error('Private credentials must not be exposed to Vite.')
}
const env = { ...process.env, VITE_SUPABASE_PASSKEYS: 'false' }
execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', output, '--emptyOutDir'], { stdio: 'inherit', env })
execFileSync(process.execPath, ['android/standalone/snapshot.mjs', resolve(output, 'public-profile.json')], { stdio: 'inherit', env })
for (const file of ['downloads', '.well-known', 'auth.html', 'sw.js']) {
  await rm(resolve(output, file), { recursive: true, force: true })
}
