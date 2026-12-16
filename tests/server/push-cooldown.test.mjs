import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recentBroadcast, formatWait } from '../../src/push/cooldown.js'

test('owner activity countdown survives reload and unlocks at the exact boundary', () => {
  const at = '2026-12-16T15:35:41Z'
  const rows = [{channel:'newsletter',at}, {channel:'browser',at,attempted:3,accepted:2}]
  assert.equal(recentBroadcast(null), null)
  assert.equal(recentBroadcast([{channel:'browser',at:'invalid'}]), null)
  assert.deepEqual(recentBroadcast(rows, Date.parse(at) + 10001), { retryAfter:290, attempted:3, accepted:2 })
  assert.equal(formatWait(recentBroadcast(rows, Date.parse(at) + 299999).retryAfter), '0:01')
  assert.equal(recentBroadcast(rows, Date.parse(at) + 300000).retryAfter, 0)
  assert.equal(recentBroadcast(rows, Date.parse(at) - 60000).retryAfter, 300)
})
