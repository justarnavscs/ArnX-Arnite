import { test } from 'node:test'
import assert from 'node:assert/strict'
import { avatarHandler, MAX_SOURCE, MAX_OUTPUT, MAX_BLOB_OUTPUT, avatarObjectKey, parseInput } from '../../server/avatars/handler.mjs'
import { validateRasterContainer, validateWebpOutput } from '../../server/avatars/raster.mjs'

const account = 'a91398cb-cf96-4846-a64f-e5d63fdf3043'
const session = '13ad53b4-f48e-49f9-b36e-e8d03ae94d5a'
const file = 'bc660ed4-c3d2-4e01-8845-0dce055942b3'
const old = 'ed095eac-d663-43ff-888a-a8066c5b7d16'
const origin = 'https://www.arnite.me'
// Real synthetic 2×2 PNG and 256×256 WebP bytes; mocked encoder avoids network/provider activation.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNMmXaCgYGBiYGBgYGBAQAU3gHGhQQGWwAAAABJRU5ErkJggg==','base64')
const webp = Buffer.from('UklGRroAAABXRUJQVlA4IK4AAAAwEQCdASoAAQABPm02mUmkIyKhICgAgA2JaW7hdrEe3AAAHf5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2TkPfbJyHvtk5D32ych77ZOQ99snIe+2ThQAD+/jSf//O1sMQVL//62vbeGFAAAAAAAAAAAAA=','base64')
const encoded = png.toString('base64')
const upload = { action: 'replace', image: encoded, extension:'png', mime:'image/png' }

function request(body, headers = {}, method = 'POST') {
  return { method, body, headers: { origin, 'content-type': 'application/json', authorization: 'Bearer signed.test.token', ...headers } }
}

async function send(handler, req) {
  const response = { headers: {}, setHeader(k, v) { this.headers[k] = v }, status(code) { this.code = code; return this },
    json(result) { this.result = result; return this } }
  await handler(req, response)
  assert.match(response.headers['Cache-Control'], /private, no-store/)
  return response
}

function setup(overrides = {}) {
  const calls = []
  const handler = avatarHandler({
    origin,
    identity: async () => { calls.push('verify'); return { actor: account, session } },
    operation: async (principal, action, key) => {
      assert.deepEqual(principal, { actor: account, session })
      calls.push(action)
      if (action === 'read' || action === 'read_check' || action === 'start') return { object: file }
      if (action === 'finish') assert.equal(key, file)
      return { previous: old }
    },
    encode: async (bytes, format) => { calls.push('encode'); assert.deepEqual(bytes,png); assert.equal(format,'png'); return webp },
    put: async (key, bytes) => { calls.push('put'); assert.equal(key, avatarObjectKey(file)); assert.equal(bytes, webp) },
    read: async key => { calls.push('fetch-object'); assert.equal(key, avatarObjectKey(file)); return webp },
    cleanup: async key => { calls.push(key); assert.equal(key, old) },
    ...overrides,
  })
  return { handler, calls }
}

test('unconfigured route fails closed and requests stay private', async () => {
  assert.equal((await send(avatarHandler(), request(upload))).code, 503)
  assert.equal((await send(avatarHandler(), request(upload, {}, 'GET'))).code, 405)
})

test('no foreign origin, forged request metadata or missing credential reaches account lookup', async () => {
  const { handler, calls } = setup()
  assert.equal((await send(handler, request(upload, { origin: 'https://wrong.example' }))).code, 403)
  assert.equal((await send(handler, request(upload, { 'sec-fetch-site': 'cross-site' }))).code, 403)
  assert.equal((await send(handler, request(upload, { authorization: '' }))).code, 401)
  assert.deepEqual(calls, [])
})

test('rejects oversize, invalid encoding, URL/identity/bucket parameters, and invalid storage keys', () => {
  assert.equal(parseInput(request({ ...upload, image: Buffer.alloc(MAX_SOURCE + 1).toString('base64') })), null)
  assert.equal(parseInput(request(upload, { 'content-length': '9999999' })), null)
  assert.equal(parseInput(request({ ...upload, image: 'YQ' })), null)
  assert.equal(parseInput(request({ ...upload, target: account })), null)
  assert.equal(parseInput(request({ action: 'read', bucket: 'anything' })), null)
  assert.equal(parseInput(request({ ...upload, image: 'https://wrong.example/photo.webp' })), null)
  assert.throws(() => avatarObjectKey('../documents/anything'))
})

test('authorizes and reserves before encoding, stores only encoded bytes and confirms before cleanup', async () => {
  const { handler, calls } = setup()
  const out = await send(handler, request(upload))
  assert.equal(out.code, 200)
  assert.equal(out.result.image, webp.toString('base64'))
  assert.deepEqual(calls, ['verify','start','encode','put','finish',old,'read_check'])
})

test('unsupported or oversized processed output never reaches storage', async () => {
  const { handler, calls } = setup({ encode: async () => Buffer.alloc(MAX_OUTPUT + 1) })
  assert.equal((await send(handler, request(upload))).code, 422)
  assert.deepEqual(calls, ['verify','start','cancel'])
})

test('rejects missing account proof and respects durable rate limits before image work', async () => {
  const rejected = setup({ identity: async () => ({ actor: account }) })
  assert.equal((await send(rejected.handler, request(upload))).code, 401)
  assert.deepEqual(rejected.calls, [])
  const limited = setup({ operation: async () => { throw { code: 'PT429' } } })
  assert.equal((await send(limited.handler, request(upload))).code, 429)
  assert.deepEqual(limited.calls, ['verify'])
})

test('ambiguous commit cannot cancel or delete a potentially active photo', async () => {
  const seen = []
  const { handler, calls } = setup({ operation: async (_, action) => {
    seen.push(action)
    if (action === 'finish') throw new Error('network')
    return { object: file }
  } })
  assert.equal((await send(handler, request(upload))).code, 503)
  assert.deepEqual(seen, ['start','finish'])
  assert.deepEqual(calls, ['verify','encode','put'])
})

test('private read obtains only the database-selected object and degrades on private Blob failure', async () => {
  const ok = setup()
  assert.equal((await send(ok.handler, request({ action: 'read' }))).result.image, webp.toString('base64'))
  assert.deepEqual(ok.calls, ['verify','read','fetch-object','read_check'])
  const unavailable = setup({ read: async () => { throw new Error('upstream') } })
  const out = await send(unavailable.handler, request({ action: 'read' }))
  assert.equal(out.code, 200)
  assert.deepEqual(out.result, { image:null, photoPresent:true, temporarilyUnavailable:true })
})

test('remove never deletes through a browser-supplied object key and cleanup outages stay retryable', async () => {
  const { handler, calls } = setup({ cleanup: async () => { throw new Error('offline') } })
  const out = await send(handler, request({ action: 'remove' }))
  assert.equal(out.code, 200)
  assert.deepEqual(out.result, { image: null })
  assert.deepEqual(calls, ['verify','remove'])
  assert.equal((await send(handler, request({ action: 'remove', object: file }))).code, 400)
})

test('server independently checks declaration and complete raster container; no disguised scripts, appended polyglots, or corrupt data',async () => {
  assert.equal(validateRasterContainer(png,'png','image/png'),'png')
  const malicious = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const variants = [
    {image:malicious.toString('base64'),extension:'jpg',mime:'image/jpeg'},
    {...upload,extension:'jpg',mime:'image/jpeg'},
    {...upload,extension:'png',mime:'image/jpeg'},
    {...upload,image:Buffer.concat([png,malicious]).toString('base64')},
    {...upload,image:png.subarray(0,png.length-1).toString('base64')},
    {...upload,image:Buffer.from(png.map((value,i)=>i===20?value^1:value)).toString('base64')},
    {image:Buffer.concat([webp,malicious]).toString('base64'),extension:'webp',mime:'image/webp'},
  ]
  for (const variant of variants) {
    const {handler,calls} = setup()
    assert.equal((await send(handler,request({action:'replace',...variant}))).code,422)
    assert.deepEqual(calls,['verify','start','cancel'])
  }
})
test('does not return stale photo after replacement or restriction during object read', async () => {
  let reads=0
  const {handler} = setup({operation:async (_,action)=>{
    assert.equal(action,reads===0?'read':'read_check')
    if (++reads===2) throw {code:'42501'}
    return {object:file}
  }})
  const out=await send(handler, request({action:'read'}))
  assert.equal(out.code,403)
  assert.equal(out.result.image,undefined)
  reads=0
  const swapped=setup({operation:async (_,action)=>({object:++reads===1?file:old})})
  assert.equal((await send(swapped.handler,request({action:'read'}))).code,409)
})

test('private delivery refuses non-256px output and metadata-bearing container bytes',async () => {
  assert.equal(validateWebpOutput(webp),true)
  const tiny=Buffer.from('UklGRjYAAABXRUJQVlA4ICoAAADwAQCdASoCAAIAAUAmJaACdLoB+AAETAAA/ttR//G7IVD7ef++9AbwMAA=','base64')
  assert.equal(validateRasterContainer(tiny,'webp','image/webp'),'webp')
  assert.equal(validateWebpOutput(tiny),false)
  const metadata=Buffer.alloc(10)
  metadata.write('EXIF')
  metadata.writeUInt32LE(2,4)
  metadata[8]=65;metadata[9]=66
  const appended=Buffer.concat([webp,metadata])
  appended.writeUInt32LE(appended.length-8,4)
  assert.equal(validateWebpOutput(appended),false)
  const out=await send(setup({read:async()=>appended}).handler,request({action:'read'}))
  assert.equal(out.code,200)
  assert.deepEqual(out.result,{image:null,photoPresent:true,temporarilyUnavailable:true})
})

test('real JPEG marker stream and early dimension caps reject oversized or trailing data',()=>{
  const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwC7RRRXunin/9k=','base64')
  assert.equal(validateRasterContainer(jpeg,'jpeg','image/jpeg'),'jpeg')
  const tooLarge=Buffer.from(jpeg)
  const sof=tooLarge.indexOf(Buffer.from([0xff,0xc0]))
  assert.ok(sof>0)
  tooLarge.writeUInt16BE(65535,sof+5)
  tooLarge.writeUInt16BE(65535,sof+7)
  assert.equal(validateRasterContainer(tooLarge,'jpg','image/jpeg'),null)
  assert.equal(validateRasterContainer(Buffer.concat([jpeg,Buffer.from('<script>')]),'jpg','image/jpeg'),null)
})

test('site or account read quota preserves distinct initials fallback and never reaches storage', async () => {
  const calls = []
  const limited = setup({operation:async (_,action) => {
    calls.push(action)
    return {object:null,photoPresent:true,temporarilyUnavailable:true}
  }})
  const out=await send(limited.handler,request({action:'read'}))
  assert.equal(out.code,200)
  assert.deepEqual(out.result,{image:null,photoPresent:true,temporarilyUnavailable:true})
  assert.deepEqual(calls,['read'])
  assert.deepEqual(limited.calls,['verify'])
})

test('bounded photo errors expose only allowlisted reasons with conservative retry windows',async()=>{
  for(const [message,reason,seconds] of [
    ['Photo upload burst limit','upload-burst',120],
    ['Photo removal burst limit','remove-burst',60],
    ['Photo account daily upload limit','account-daily','day'],
    ['Photo site daily upload limit','site-daily','day'],
    ['Photo capacity reached','capacity',null],
    ['secret-provider-value','unknown',null],
  ]){
    const {handler,calls}=setup({operation:async()=>{throw Object.assign(Error(message),{code:'PT429'})}})
    const out=await send(handler,request(reason==='remove-burst'?{action:'remove'}:upload))
    assert.equal(out.code,429)
    assert.equal(out.result.reason,reason)
    assert.ok(!JSON.stringify(out.result).includes('secret-provider-value'))
    if(seconds==='day') assert.ok(Number(out.headers['Retry-After'])>=1&&Number(out.headers['Retry-After'])<=86400)
    else if(seconds===null) assert.equal(out.headers['Retry-After'],undefined)
    else assert.equal(out.headers['Retry-After'],String(seconds))
    assert.deepEqual(calls,['verify'])
  }
})
test('processing failures remain charged reservations and never write partial pixels or replace current photo',async()=>{
  const events=[]
  const {handler,calls}=setup({encode:async()=>{throw Error('private-decoder-sentinel')},report:event=>events.push(event)})
  const out=await send(handler,request(upload))
  assert.equal(out.code,422)
  assert.match(out.result.error,/Export a still JPEG, PNG or WebP/)
  assert.ok(!JSON.stringify(out.result).includes('private-decoder-sentinel'))
  assert.deepEqual(calls,['verify','start','cancel'])
  assert.deepEqual(events,['replace-processing-rejected'])
})

test('500 KB Blob route refuses legacy ticket before encoding or storage and admits exact v3 reservation',async()=>{
 const missing=setup({outputLimit:MAX_BLOB_OUTPUT})
 assert.equal((await send(missing.handler,request(upload))).code,503)
 assert.deepEqual(missing.calls,['verify','start','cancel'])
 const events=[]
 const valid=setup({outputLimit:MAX_BLOB_OUTPUT,operation:async(_principal,action)=>{events.push(action);return ['start','read_check'].includes(action)?{object:file,reservedBytes:500000}:{previous:old}}})
 assert.equal((await send(valid.handler,request(upload))).code,200)
 assert.deepEqual(events,['start','finish','read_check'])
 assert.ok(valid.calls.includes('put'))
 const oversize=setup({outputLimit:MAX_BLOB_OUTPUT,operation:async(_p,a)=>a==='start'?{object:file,reservedBytes:500000}:{},encode:async()=>Buffer.alloc(500001)})
 assert.equal((await send(oversize.handler,request(upload))).code,422)
 assert.ok(!oversize.calls.includes('put'))
})
