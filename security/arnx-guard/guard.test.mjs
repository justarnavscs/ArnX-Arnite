import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, chmodSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { inspect, provision, loadTokens, LIMIT } from './guard.mjs'
import { makeServer } from './server.mjs'

const marker = randomBytes(16).toString('hex')
const frame = (text, type = 'prompt') => Buffer.from(JSON.stringify({ request_id: 'req_test', type, messages: [{ content: [{ type: 'tool_result', text }] }] }))
const check = body => inspect(body, [marker], 'req_test').action
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'arnx-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  for (const name of ['private','boundary']) mkdirSync(join(base,name), { mode: 0o700 })
  return [join(base,'private','registry'), join(base,'boundary')]
}
test('provision private random decoys, refuse overwrite, reject exposed permissions', t => {
  const [path, dir] = fixture(t)
  provision(path, dir)
  const tokens = loadTokens(path)
  assert.equal(tokens.length, 3)
  for (const name of readdirSync(dir)) {
    const value = readFileSync(join(dir,name), 'utf8').trim()
    assert.ok(tokens.includes(value) && name.includes(value))
  }
  assert.throws(() => provision(path, dir))
  chmodSync(path, 0o644)
  assert.throws(() => loadTokens(path))
  chmodSync(path, 0o600)
  writeFileSync(path, '')
  assert.throws(() => loadTokens(path))
})
test('initialization rejects Git trees and overlapping directories', t => {
  const [path, dir] = fixture(t)
  assert.throws(() => provision(path, join(dir,'..','private')))
  mkdirSync(join(dir,'.git'))
  assert.throws(() => provision(path, dir))
})
test('local CLI never prints raw input and uses distinct exit codes', t => {
  const [path, dir] = fixture(t)
  provision(path, dir)
  const secret = loadTokens(path)[0]
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
  for (const [file, input, expected] of [[path,'normal',0],[path,secret,2],[path+'.missing',secret,1]]) {
    const result = spawnSync(process.execPath,[cli,'check',file],{input:frame(input)})
    assert.equal(result.status, expected)
    assert.ok(!String(result.stdout).includes(secret) && !String(result.stderr).includes(secret))
  }
})
test('allows ordinary and new frame types, blocks nested or escaped markers and invalid JSON', () => {
  assert.equal(check(frame('regular')), 'allow')
  assert.equal(check(frame('regular','future_event')), 'allow')
  assert.equal(check(frame('prefix ' + marker + ' suffix')), 'deny')
  assert.equal(check(frame(marker,'tool_call')), 'deny')
  const escaped = [...marker].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
  assert.equal(check(Buffer.from(frame(marker).toString().replace(marker,escaped))), 'deny')
  assert.equal(check(Buffer.from('{')), 'deny')
  assert.equal(check(Buffer.from('{"type":"prompt","request_id":"other"}')), 'deny')
})
test('inspects file contents when supplied and checks names even when bytes are absent', () => {
  const file = (file_name,content) => Buffer.from(JSON.stringify({request_id:'req_test',type:'file',file:{file_name,content}}))
  assert.equal(check(file('doc',{type:'base64',data:Buffer.from(marker).toString('base64')})), 'deny')
  assert.equal(check(file('doc',{type:'base64',data:'???'})), 'deny')
  assert.equal(check(file(marker,{type:'not_sent'})), 'deny')
  assert.equal(check(file('doc',{type:'not_sent'})), 'allow')
})
test('requires signing keys and registry', () => {
  for (const secret of ['', 'not-a-key','whsec_YQ==']) assert.throws(() => makeServer({secret,tokens:[marker]}))
  assert.throws(() => makeServer({secret:'whsec_'+randomBytes(32).toString('base64'),tokens:[]}))
})
async function listen(t) {
  const keys = [randomBytes(32),randomBytes(32)]
  const log = []
  const server = makeServer({secret: keys.map(k => 'whsec_' + k.toString('base64')).join(' '), tokens:[marker], audit: s => log.push(s)})
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => {server.close();server.closeAllConnections()})
  const url = 'http://127.0.0.1:' + server.address().port + '/inference'
  function send(body, key = keys[0], offset = 0, signed = body) {
    const time = String(Math.floor(Date.now()/1000)+offset)
    const signature = createHmac('sha256',key).update('req_test.'+time+'.').update(signed).digest('base64')
    return fetch(url,{method:'POST',body,headers:{'Content-Type':'application/json','webhook-id':'req_test',
      'webhook-timestamp':time,'webhook-signature':'v2,ignored v1,'+signature}})
  }
  return {send,keys,log,url}
}
test('signed HTTP flow supports rotation, redacts audit output and returns a valid denial', async t => {
  const {send, keys, log} = await listen(t)
  for (const key of keys) assert.deepEqual(await (await send(frame('ok'),key)).json(),{action:'allow'})
  const response = await send(frame('sensitive '+marker))
  assert.equal(response.status,200)
  const verdict = await response.json()
  assert.equal(verdict.action,'deny')
  assert.equal(log.length,1)
  assert.equal(JSON.parse(log[0]).reference_id,verdict.reference_id)
  for(const value of ['sensitive',marker,'req_test']) assert.ok(!JSON.stringify([verdict,log]).includes(value))
})
test('rejects unsigned, tampered, stale, future and wrongly signed deliveries', async t => {
  const {send,url,log} = await listen(t)
  assert.equal((await fetch(url,{method:'POST',body:'{}'})).status,401)
  assert.equal((await fetch(url)).status,404)
  for (const offset of [-305,305]) assert.equal((await send(frame('ok'),undefined,offset)).status,401)
  assert.equal((await send(frame(marker),undefined,0,frame('ok'))).status,401)
  assert.equal((await send(frame('ok'),randomBytes(32))).status,401)
  assert.equal(log.length,0)
})
test('accepts a signed 64 MiB frame and checks the final bytes', async t => {
  const {send} = await listen(t)
  const tail = frame(marker)
  const body = Buffer.alloc(LIMIT,32)
  tail.copy(body,LIMIT-tail.length)
  assert.equal((await (await send(body)).json()).action,'deny')
})
