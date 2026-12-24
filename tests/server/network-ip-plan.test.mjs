import assert from 'node:assert/strict'
import test from 'node:test'
import { ARNITE_NETWORK_HOST, exactIp, networkSnapshot, planIpChange } from '../../server/network-ip-plan.mjs'

const note = 'Arnite Admin: managed IP v1'
const ip = '192.0.2.11'
const row = { id: 'ip_123', hostname: ARNITE_NETWORK_HOST, ip, action: 'log', notes: note }
const config = { version: 4, firewallEnabled: true, ips: [row, { id: 'other', hostname: '*', ip: '192.0.2.15', action:'deny', notes: 'manual' }] }
const args = (input, extra={}) => ({ config, input: { version: 4, ...input }, ownerIp: '198.51.100.1', protectedIps: ['203.0.113.2'], ...extra })
const deny = error => error.code === 'IP_CHANGE_REJECTED'

test('canonical exact IP validation rejects wildcard ranges, hostnames and zone identifiers', () => {
  for (const x of ['0.0.0.0/0', '192.0.2.1/24', '*', 'arnite.me', 'fe80::1%eth0', ' 192.0.2.1', '192.000.2.1']) assert.equal(exactIp(x), null)
  assert.equal(exactIp('2001:0db8:0:0::0001'), '2001:db8::1')
  assert.equal(exactIp('::ffff:192.0.2.11'), ip)
})

test('snapshot excludes independently managed network and security settings', () => {
  assert.deepEqual(networkSnapshot(config), { version: 4, rules: [{ id: row.id, ip, action: 'log' }] })
  assert.throws(() => networkSnapshot({ ...config, firewallEnabled:false }), deny)
})

test('observe only single exact IP, never insert an immediate deny', () => {
  assert.deepEqual(planIpChange(args({ operation:'observe', ip:'192.0.2.12', action:'deny', hostname:'*' })), {
    action:'ip.insert', value:{ hostname: ARNITE_NETWORK_HOST, ip:'192.0.2.12', action:'log', notes:note },
  })
  for (const x of [ip, '192.0.2.15', '198.51.100.1', '::ffff:198.51.100.1', '203.0.113.2', '0.0.0.0/0']) {
    assert.throws(() => planIpChange(args({ operation:'observe', ip:x })), deny)
  }
})

test('block requires reviewed log rule, matching target, current version and protected network check', () => {
  const input = { operation:'block', id:row.id, ip }
  assert.throws(() => planIpChange(args(input)), deny)
  assert.throws(() => planIpChange(args(input, { reviewed:true, ownerIp:'::ffff:192.0.2.11' })), deny)
  assert.throws(() => planIpChange(args({ ...input, version:3 }, { reviewed:true })), deny)
  assert.throws(() => planIpChange(args({ ...input, ip:'192.0.2.99' }, { reviewed:true })), deny)
  assert.throws(() => planIpChange(args(input, { reviewed:true, ownerIp:null })), deny)
  assert.deepEqual(planIpChange(args(input, { reviewed:true })), { action:'ip.update', id:row.id, value:{ hostname:ARNITE_NETWORK_HOST, ip, action:'deny', notes:note } })
})

test('unblock is scoped to a specific managed rule: no full config or external rule mutation', () => {
  assert.deepEqual(planIpChange(args({ operation:'unblock', id:row.id, ip })), { action:'ip.remove', id:row.id })
  assert.throws(() => planIpChange(args({ operation:'unblock', id:'other', ip:'192.0.2.15' })), deny)
  assert.throws(() => planIpChange(args({ operation:'firewallEnabled', value:false })), deny)
})
