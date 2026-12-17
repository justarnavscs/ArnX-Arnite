// Build input for an offline first launch. Fetch only the live, public row.
import { writeFile } from 'node:fs/promises'

const base = 'https://qitdgnsojjjlbjnhmxif.supabase.co'
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
if (!key?.startsWith('sb_publishable_') || process.env.VITE_SUPABASE_URL !== base)
  throw new Error('Set the Arnite public project URL and publishable key.')
const url = new URL('/rest/v1/arnite_site_versions?stage=eq.published&select=content&limit=1', base)
const response = await fetch(url, {
  headers: { apikey: key }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000),
})
if (!response.ok) throw new Error('Could not fetch the public portfolio for the offline bundle.')
const rows = await response.json()
const content = rows?.[0]?.content ?? {}
if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('Invalid public portfolio shape')
const json = JSON.stringify(content)
if (Buffer.byteLength(json) > 262144) throw new Error('Public portfolio snapshot exceeds its size limit')
await writeFile(process.argv[2], json, { flag: 'wx' })
