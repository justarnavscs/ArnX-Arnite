import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Public output only, never the server bundle or environment. No token values in logs.
const BINARY = new Set(['.apk', '.pdf', '.zip', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.ogg', '.wav', '.mov'])
const MAX_FILES = 5000
const MAX_DEPTH = 16
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024

// High-confidence shapes only; arbitrary "token" names, public keys and hashes are not secrets.
const markers = [
  ['SupabaseSecretKey', /\bsb_secret_[A-Za-z0-9_-]{24,200}\b/],
  ['GitHubToken', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,255})\b/],
  ['ResendToken', /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,80}\b/],
  ['VercelBlobWriteToken', /\bvercel_blob_rw_[A-Za-z0-9]{8,32}_[A-Za-z0-9]{20,160}\b/],
  ['PrivateKeyPem', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['OpenAIProjectKey', /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{40,240}\b/],
  ['JavaScriptSourceMap', /(?:^\s*\/\/[#@]\s*sourceMappingURL\s*=|\/\*[#@]\s*sourceMappingURL\s*=)/m],
]
const jwtShape = /\beyJ[A-Za-z0-9_-]{6,1024}\.[A-Za-z0-9_-]{6,4096}\.[A-Za-z0-9_-]{6,1024}\b/g

export function sensitiveName(relativePath) {
  const pieces = relativePath.split(path.sep)
  if (pieces.some(part => /^\.git$/i.test(part))) return 'GitMetadata'
  const last = pieces.at(-1)
  if (/\.map$/i.test(last)) return 'SourceMapFile'
  if (/^\.env(?:\.|$)/i.test(last)) return 'EnvironmentFile'
  if (/^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)$/i.test(last) || /\.(?:pem|p12|pfx|key)$/i.test(last)) return 'PrivateKeyFile'
  return null
}

export function indicatorCategories(text) {
  const result = markers.filter(([, regexp]) => regexp.test(text)).map(([category]) => category)
  for (const [candidate] of text.matchAll(jwtShape)) {
    try {
      const [, payload] = candidate.split('.')
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      if (claims && claims.role === 'service_role') {
        result.push('SupabaseServiceRoleJwt')
        break
      }
    } catch { /* JWT-looking data may not be a JWT; do not print it. */ }
  }
  return result
}

function pathRef(relativePath) {
  return createHash('sha256').update(relativePath).digest('hex').slice(0, 16)
}
function fail(category, relativePath = '.') {
  // Never print untrusted filenames, arbitrary filesystem exceptions, or matching values.
  throw new Error('Public release blocked: ' + category + ' at path reference ' + pathRef(relativePath))
}

export async function checkPublicRelease(root) {
  let files = 0
  let textFiles = 0
  let skippedBinary = 0
  let bytesScanned = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  async function inspect(directory, depth) {
    if (depth > MAX_DEPTH) fail('DirectoryDepthExceeded', path.relative(root, directory))
    let entries
    try { entries = await readdir(directory, { withFileTypes: true }) } catch { fail('DirectoryReadFailed', path.relative(root, directory)) }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      const relative = path.relative(root, full)
      if (++files > MAX_FILES) fail('EntryLimitExceeded', relative)
      const named = sensitiveName(relative)
      if (named) fail(named, relative)
      if (entry.isSymbolicLink()) fail('UnexpectedSymlink', relative)
      if (entry.isDirectory()) { await inspect(full, depth + 1); continue }
      if (!entry.isFile()) fail('UnexpectedSpecialFile', relative)
      // Binary media/fonts and APKs are not represented as scanned text. Existing APK
      // digest check remains separate; this is not a binary scanner.
      if (BINARY.has(path.extname(relative).toLowerCase())) { skippedBinary++; continue }
      let size
      let content
      try { size = (await lstat(full)).size } catch { fail('FileStatFailed', relative) }
      if (size > MAX_FILE_BYTES || bytesScanned + size > MAX_TOTAL_BYTES) fail('TextScanBudgetExceeded', relative)
      try { content = await readFile(full) } catch { fail('FileReadFailed', relative) }
      if (content.length > MAX_FILE_BYTES || bytesScanned + content.length > MAX_TOTAL_BYTES) fail('TextScanBudgetExceeded', relative)
      let text
      try { text = decoder.decode(content) } catch { fail('UnrecognizedBinaryFile', relative) }
      bytesScanned += content.length
      textFiles++
      const indicators = indicatorCategories(text)
      if (indicators.length) fail(indicators.join(','), relative)
    }
  }
  try {
    const stat = await lstat(root)
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('UnexpectedOutputRoot')
  } catch { fail('OutputUnavailable') }
  await inspect(root, 0)
  if (textFiles === 0) fail('EmptyPublicTextOutput')
  return { files, textFiles, skippedBinary, bytesScanned }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log('Verified public release artifacts', await checkPublicRelease(path.resolve('dist')))
  } catch (error) {
    // Only the deliberately constructed category/path digest may be printed.
    const message = error instanceof Error && /^Public release blocked: [A-Za-z,]+ at path reference [a-f0-9]{16}$/.test(error.message)
      ? error.message : 'Public release scan failed; details withheld'
    console.error(message)
    process.exitCode = 1
  }
}
