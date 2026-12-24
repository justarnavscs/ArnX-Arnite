import { randomBytes, randomUUID } from 'node:crypto'
import { constants, openSync, closeSync, fstatSync, readFileSync, writeFileSync, statSync, lstatSync, realpathSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'

export const LIMIT = 64 * 1024 * 1024

// The two directories must be administered by a trusted operator.
function privateDirectory(path) {
  const dir = realpathSync(path)
  const stat = statSync(dir)
  if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw Error('Unsafe directory')
  for (let p = dir; ; p = dirname(p)) {
    try { lstatSync(join(p, '.git')) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      if (p === dirname(p)) break
      continue
    }
    throw Error('Refusing to generate secrets in a checkout')
  }
  return dir
}

export function provision(registry, boundary) {
  const home = privateDirectory(dirname(registry))
  const location = privateDirectory(boundary)
  if (home === location || home.startsWith(location + '/') || location.startsWith(home + '/')) {
    throw Error('Separate the protected locations')
  }
  const tokens = [0, 1, 2].map(() => randomBytes(16).toString('hex'))
  const options = { flag: 'wx', mode: 0o600 }
  writeFileSync(join(home, basename(registry)), tokens.join('\n') + '\n', options)
  // Save the registry first so a partial failure never leaves unregistered markers.
  for (const [index, token] of tokens.entries()) {
    writeFileSync(join(location, ['0-', 'm-', 'z-'][index] + token), token + '\n', options)
  }
}

export function loadTokens(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || (s.mode & 0o077) || s.size > 4096 ||
      ![0, process.getuid()].includes(s.uid)) throw Error('Unsafe registry')
    const tokens = readFileSync(fd, 'utf8').trim().split(/\r?\n/)
    if (tokens.length > 32 || new Set(tokens).size !== tokens.length ||
      !tokens.every(t => /^[a-f0-9]{32}$/.test(t))) throw Error('Invalid registry')
    return tokens
  } finally { closeSync(fd) }
}

function deny() {
  return { action: 'deny', deny_reason: 'ArnX blocked this operation under the workspace data policy.', reference_id: randomUUID() }
}

// Scan the raw frame, then decoded JSON strings including keys and escaped characters.
// No prompt, file, caller identity or marker is returned in a verdict.
export function inspect(raw, tokens, expectedId) {
  if (!tokens?.length || !Buffer.isBuffer(raw) || !raw.length || raw.length > LIMIT) return deny()
  const hit = value => tokens.some(t => value.includes(t))
  if (hit(raw)) return deny()
  try {
    const frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return deny()
    if (expectedId !== undefined && (frame.request_id !== expectedId || typeof frame.type !== 'string')) return deny()
    const pending = [frame]
    let count = 0
    while (pending.length) {
      const item = pending.pop()
      if (typeof item === 'string') {
        if (hit(item)) return deny()
      } else if (item && typeof item === 'object') {
        for (const key in item) {
          if (!Object.hasOwn(item, key)) continue
          if (++count > 500000 || hit(key)) return deny()
          pending.push(item[key])
        }
      }
    }
    const content = frame.type === 'file' && frame.file?.content
    if (content?.type === 'base64') {
      const data = content.data
      if (typeof data !== 'string' || data.length % 4 || /[^A-Za-z0-9+/=]/.test(data)) return deny()
      const file = Buffer.from(data, 'base64')
      if (file.toString('base64') !== data || hit(file)) return deny()
    }
    return { action: 'allow' }
  } catch { return deny() }
}
