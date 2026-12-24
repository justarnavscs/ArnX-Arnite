// Pure planning module. It is deliberately not connected to an HTTP route or credential.
// A future caller must enforce current creator identity, fresh TOTP, trusted ingress,
// durable rate/attempt logging and explicit action confirmation BEFORE calling this module.
import { isIP } from 'node:net'

export const ARNITE_NETWORK_HOST = 'www.arnite.me'
const NOTES = 'Arnite Admin: managed IP v1'
const MAX_RULES = 128
const idPattern = /^[A-Za-z0-9_-]{1,180}$/u

export function exactIp(value) {
  if (typeof value !== 'string' || value.length > 64 || value !== value.trim() || value.includes('%')) return null
  if (isIP(value) === 4) return value
  if (isIP(value) !== 6) return null
  // URL canonicalizes equivalent IPv6 spellings; treat IPv4-mapped forms as IPv4.
  const ip = new URL('http://[' + value + ']/').hostname.slice(1, -1)
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/u.exec(ip)
  if (!mapped) return ip
  const high = Number.parseInt(mapped[1], 16), low = Number.parseInt(mapped[2], 16)
  return [high >>> 8, high & 255, low >>> 8, low & 255].join('.')
}

function refuse(message) {
  const error = new Error(message)
  error.code = 'IP_CHANGE_REJECTED'
  return error
}

export function networkSnapshot(config) {
  if (!config || config.firewallEnabled !== true ||
      !Number.isSafeInteger(config.version) || config.version < 0 ||
      !Array.isArray(config.ips) || config.ips.length > MAX_RULES) throw refuse('Firewall configuration unavailable.')
  // Only expose app-owned exact-host IP rules, never unrelated firewall configuration.
  const rows = config.ips.filter(row => row?.notes === NOTES && row.hostname === ARNITE_NETWORK_HOST &&
    typeof row.id === 'string' && idPattern.test(row.id) && exactIp(row.ip) && ['log','deny'].includes(row.action))
  return { version: config.version, rules: rows.map(row => ({ id: row.id, ip: exactIp(row.ip), action: row.action })) }
}

// A plan contains a single narrow provider PATCH, not a whole configuration replacement.
// 'reviewed' must be based on a confirmed server-side review record, not a client boolean.
export function planIpChange({ config, input, ownerIp, protectedIps, reviewed = false }) {
  const snapshot = networkSnapshot(config)
  if (!input || !Number.isSafeInteger(input.version) || input.version !== snapshot.version) throw refuse('Firewall changed; refresh and review.')
  const ownIp = exactIp(ownerIp)
  if (!ownIp || !Array.isArray(protectedIps) || protectedIps.some(value => !exactIp(value))) throw refuse('Trusted owner network unavailable.')
  const protectedSet = new Set([ownIp, ...protectedIps.map(exactIp)])
  const operation = input.operation
  if (operation === 'observe') {
    const ip = exactIp(input.ip)
    if (!ip || protectedSet.has(ip)) throw refuse('Enter a single IP that does not match a protected network.')
    // Do not shadow an externally maintained exact IP or add duplicate owned rules.
    if (config.ips.some(row => exactIp(row?.ip) === ip && [ARNITE_NETWORK_HOST, '*'].includes(row.hostname))) throw refuse('An IP rule already exists.')
    return { action: 'ip.insert', value: { hostname: ARNITE_NETWORK_HOST, ip, action: 'log', notes: NOTES } }
  }
  if (!['block','unblock'].includes(operation) || typeof input.id !== 'string') throw refuse('Unsupported action.')
  const row = snapshot.rules.find(rule => rule.id === input.id)
  if (!row || row.ip !== exactIp(input.ip)) throw refuse('Rule does not match the reviewed IP.')
  if (operation === 'unblock') return { action: 'ip.remove', id: row.id }
  if (!reviewed || row.action !== 'log' || protectedSet.has(row.ip)) throw refuse('Review observed traffic and verify the target before blocking.')
  return { action: 'ip.update', id: row.id, value: { hostname: ARNITE_NETWORK_HOST, ip: row.ip, action: 'deny', notes: NOTES } }
}
