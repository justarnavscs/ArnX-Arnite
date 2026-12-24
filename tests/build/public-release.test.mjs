import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { checkPublicRelease, indicatorCategories, sensitiveName } from '../../scripts/check-public-release.mjs'
const synthetic = char => char.repeat(48)
const unsignedFixtureJwt = role => {
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url')
  return encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({ role, synthetic: true }) + '.' + synthetic('A')
}
test('recognizes structured private markers without treating intended browser keys as credentials', () => {
  assert.deepEqual(indicatorCategories([
    'sb_publishable_' + synthetic('P'), unsignedFixtureJwt('anon'), 'token', 'public-key',
    'client-secret-name', 'sha384-' + synthetic('a'), '-----BEGIN PUBLIC KEY-----',
  ].join(' ')), [])
  for (const [value, category] of [
    ['sb_secret_' + synthetic('s'), 'SupabaseSecretKey'],
    ['ghp_' + 'G'.repeat(36), 'GitHubToken'],
    ['re_' + 'A'.repeat(8) + '_' + synthetic('b'), 'ResendToken'],
    ['vercel_blob_rw_' + 'r'.repeat(12) + '_' + synthetic('b'), 'VercelBlobWriteToken'],
    ['-----BEGIN PRIVATE KEY-----', 'PrivateKeyPem'],
    ['sk-proj-' + synthetic('S'), 'OpenAIProjectKey'],
    [unsignedFixtureJwt('service_role'), 'SupabaseServiceRoleJwt'],
    ['x\n//# sourceMappingURL=src.map', 'JavaScriptSourceMap'],
    ['x /*# sourceMappingURL=inline */', 'JavaScriptSourceMap'],
  ]) {
    assert.ok(indicatorCategories(value).includes(category), category)
  }
})
test('filename checks apply recursively and to case-insensitive names', () => {
  assert.equal(sensitiveName(path.join('assets', 'nested', 'app.js.MAP')), 'SourceMapFile')
  assert.equal(sensitiveName(path.join('public', '.env.local')), 'EnvironmentFile')
  assert.equal(sensitiveName(path.join('nested', '.git', 'config')), 'GitMetadata')
  assert.equal(sensitiveName(path.join('assets', 'private.pem')), 'PrivateKeyFile')
  assert.equal(sensitiveName(path.join('public', 'Arnite.apk.sha256')), null)
  assert.equal(sensitiveName(path.join('public', '.well-known', 'assetlinks.json')), null)
})
test('walk is bounded, verifies public text, ignores known binaries, and redacts findings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'release-guard-'))
  try {
    await mkdir(path.join(root, 'assets', 'deep'), { recursive: true })
    const html = '<meta name="x" content="sb_publishable_' + synthetic('P') + '">'
    await writeFile(path.join(root, 'index.html'), html)
    await writeFile(path.join(root, 'assets', 'logo.webp'), Buffer.from([0, 255, 1]))
    const stats = await checkPublicRelease(root)
    assert.equal(stats.textFiles, 1)
    assert.equal(stats.skippedBinary, 1)
    assert.equal(stats.bytesScanned, Buffer.byteLength(html))
    const token = 'sb_secret_' + synthetic('s')
    const bad = path.join(root, 'assets', 'deep', token + '.js')
    await writeFile(bad, token)
    await assert.rejects(checkPublicRelease(root), error => {
      assert.match(error.message, /SupabaseSecretKey at path reference [a-f0-9]{16}$/)
      assert.ok(!error.message.includes(token))
      assert.ok(!error.message.includes(root))
      return true
    })
    await rm(bad)
    await writeFile(path.join(root, 'assets', 'deep', 'file.js.map'), '{}')
    await assert.rejects(checkPublicRelease(root), /SourceMapFile/)
    await rm(path.join(root, 'assets', 'deep', 'file.js.map'))
    await writeFile(path.join(root, 'huge.txt'), Buffer.alloc(8 * 1024 * 1024 + 1, 65))
    await assert.rejects(checkPublicRelease(root), /TextScanBudgetExceeded/)
    await rm(path.join(root, 'huge.txt'))
    await symlink(path.join(root, 'index.html'), path.join(root, 'shadow.html'))
    await assert.rejects(checkPublicRelease(root), /UnexpectedSymlink/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
