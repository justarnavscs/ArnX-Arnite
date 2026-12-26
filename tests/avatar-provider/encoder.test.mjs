import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { encodeProfilePhoto, providerFromEnv, makePrivateAvatarStorage, cleanupProviderFromEnv } from '../../docs/rollouts/arnite-avatar-provider.mjs'
import { validateWebpOutput } from '../../server/avatars/raster.mjs'
const source=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4QC6RXhpZgAATU0AKgAAAAgAAwESAAMAAAABAAYAAAE7AAIAAAAZAAAAMoglAAQAAAABAAAATAAAAABzeW50aGV0aWMtYXZhdGFyLWZpeHR1cmUAAAAEAAEAAgAAAAJOAAAAAAIABQAAAAMAAACCAAMAAgAAAAJFAAAAAAQABQAAAAMAAACaAAAAAAAAAAwAAAABAAAAIgAAAAEAAAA4AAAAAQAAABcAAAABAAAALQAAAAEAAAAGAAAAAf/bAEMABgQFBgUEBgYFBgcHBggKEAoKCQkKFA4PDBAXFBgYFxQWFhodJR8aGyMcFhYgLCAjJicpKikZHy0wLSgwJSgpKP/bAEMBBwcHCggKEwoKEygaFhooKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKP/AABEIAAMABAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/ANGiiivpj54//9k=','base64')
const animated=Buffer.from('UklGRsQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GSgAAAAAAAAAAAAEAAAEAACwBAAJWUDggMgAAADABAJ0BKgIAAgABQCYloAADcAD+8ut///mwP/bz/wR6Af//0uD//pcH//S4P/SkAAAAQU5NRkYAAAAAAAAAAAABAAABAAAsAQAAVlA4IC4AAAA0AQCdASoCAAIAAAAmJaAAA3AA/vtV4///S4P/+lwf/9Lg/9Lg//rV5Vesq6AA','base64')
test('real Sharp decoder strips synthetic EXIF/GPS and saves fixed pixels under 50KB',async()=>{
  const meta=await sharp(source).metadata()
  assert.ok(meta.exif?.length)
  assert.equal(meta.orientation,6)
  for(const [type,input] of [['jpeg',source],['png',await sharp(source).png().toBuffer()],['webp',await sharp(source).webp().toBuffer()]]) {
    const encoded=await encodeProfilePhoto(input,type)
    assert.ok(validateWebpOutput(encoded))
    const out=await sharp(encoded).metadata()
    assert.equal(out.format,'webp');assert.equal(out.width,256);assert.equal(out.height,256)
    assert.equal(out.exif,undefined);assert.equal(out.xmp,undefined);assert.equal(out.icc,undefined)
    assert.ok(encoded.length<=50_000)
  }
})
test('real decoder rejects animation, spoofed script, trailing bytes and huge dimensions before re-encoding',async()=>{
  assert.equal(await encodeProfilePhoto(animated,'webp'),null)
  assert.equal(await encodeProfilePhoto(Buffer.from('<svg><script>1</script></svg>'),'jpeg'),null)
  assert.equal(await encodeProfilePhoto(Buffer.concat([source,Buffer.from('<script>')]),'jpeg'),null)
  const huge=Buffer.from(source), sof=huge.indexOf(Buffer.from([0xff,0xc0]))
  huge.writeUInt16BE(65535,sof+5);huge.writeUInt16BE(65535,sof+7)
  assert.equal(await encodeProfilePhoto(huge,'jpeg'),null)
  assert.equal(providerFromEnv({}),null)
})

test('private Blob adapter pins immutable paths, private access, and never passes a static token', async () => {
  const store='store_testabc1234', id='00000000-0000-4000-8000-000000000001'
  const key='avatars/v1/'+id+'.webp', bytes=await encodeProfilePhoto(source,'jpeg')
  const meta={pathname:key, contentType:'image/webp', url:'https://testabc1234.private.blob.vercel-storage.com/'+key,size:bytes.length}
  const calls=[]
  const storeApi=makePrivateAvatarStorage(store,{
    put: async (path,content,opts) => {
      calls.push(['put',path]);assert.equal(content,bytes)
      assert.equal(opts.storeId,store);assert.equal(opts.access,'private')
      assert.equal(opts.allowOverwrite,false);assert.equal(opts.addRandomSuffix,false)
      assert.equal(opts.multipart,false);assert.equal(opts.contentType,'image/webp')
      assert.equal(opts.token,undefined);assert.ok(opts.abortSignal)
      return meta
    },
    get: async (path,opts) => {
      calls.push(['get',path]);assert.equal(opts.access,'private');assert.equal(opts.useCache,false);assert.equal(opts.storeId,store)
      return {statusCode:200,blob:meta,stream:new ReadableStream({start(c){c.enqueue(bytes);c.close()}})}
    },
    del: async (path,opts) => {calls.push(['del',path]);assert.equal(opts.storeId,store);assert.equal(opts.token,undefined)},
  })
  await storeApi.put(key,bytes)
  assert.deepEqual(await storeApi.read(key),bytes)
  await storeApi.remove(key)
  assert.deepEqual(calls,[['put',key],['get',key],['del',key]])
  await assert.rejects(storeApi.put('https://evil.test/',bytes))
  await assert.rejects(storeApi.read('../secret'))
  assert.equal(calls.length,3)
})
test('private Blob adapter rejects public/mismatched metadata, and bounds returned bytes',async()=>{
  const key='avatars/v1/00000000-0000-4000-8000-000000000001.webp'
  const bytes=await encodeProfilePhoto(source,'jpeg')
  const base={pathname:key,contentType:'image/webp',url:'https://testabc1234.private.blob.vercel-storage.com/'+key,size:bytes.length}
  for(const meta of [{...base,url:'https://testabc1234.public.blob.vercel-storage.com/'+key},{...base,pathname:'other'}, {...base,size:50_001},{...base,size:bytes.length-1}]) {
    const store=makePrivateAvatarStorage('store_testabc1234',{
      put:async()=>meta,get:async()=>({statusCode:200,blob:meta,stream:new ReadableStream({start(c){c.enqueue(bytes);c.close()}})})
    })
    await assert.rejects(store.read(key))
    if(meta.url!==base.url || meta.pathname!==base.pathname) await assert.rejects(store.put(key,bytes))
  }
  const missing=makePrivateAvatarStorage('store_testabc1234',{get:async()=>null})
  assert.equal(await missing.read(key),null)
  assert.equal(providerFromEnv({ARNITE_ACCOUNT_AVATARS:'true',ARNITE_AVATAR_BLOB_STORE_ID:'store_testabc1234',BLOB_STORE_ID:'store_wrong1234'}),null)
})

test('hosted OIDC setup relies on trusted runtime and SDK request context, never on a stored token', () => {
  const base={
    ARNITE_ACCOUNT_AVATARS:'true',VITE_ARNITE_ACCOUNT_AVATARS:'true',ARNITE_AVATAR_BLOB_CAPACITY_V3:'true',VERCEL:'1',VERCEL_ENV:'production',
    VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co/',
    ARNITE_AVATAR_SCOPED_WORKER:'true', VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture_only_not_a_real_key_000',
    ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com', ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40),
    ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',
    ARNITE_AVATAR_ORIGIN:'https://www.arnite.me',
    ARNITE_AVATAR_BLOB_STORE_ID:'store_Testabc1234',BLOB_STORE_ID:'store_Testabc1234',
  }
  // Construction only: no SDK/provider requests or real credentials. Hosted SDK
  // calls obtain OIDC from Vercel request context at invocation time.
  assert.ok(providerFromEnv(base))
  assert.equal(providerFromEnv({...base,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'sb_secret_fixture_only_not_a_real_key_000'}),null)
  assert.equal(providerFromEnv({...base,ARNITE_AVATAR_WORKER_PASSWORD:undefined}),null)
  assert.equal(providerFromEnv({...base,ARNITE_AVATAR_SCOPED_WORKER:'false'}),null)
  assert.equal(providerFromEnv({...base,VERCEL_ENV:'preview'}),null)
  assert.equal(providerFromEnv({...base,VERCEL:'0'}),null)
  assert.equal(providerFromEnv({...base,BLOB_STORE_ID:'store_testabc1234'}),null)
  assert.equal(providerFromEnv({...base,BLOB_READ_WRITE_TOKEN:'not-allowed'}),null)
  assert.equal(providerFromEnv({...base,VERCEL_BLOB_API_URL:'https://wrong.example'}),null)
  assert.equal(providerFromEnv({...base,NEXT_PUBLIC_VERCEL_BLOB_API_URL:'https://wrong.example'}),null)
})

test('cleanup provider is separately production-gated; disabled upload does not block retirement job',()=>{
  const base={
    ARNITE_AVATAR_CLEANUP_ENABLED:'true',VERCEL:'1',VERCEL_ENV:'production',
    VITE_SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co/',
    ARNITE_AVATAR_SCOPED_WORKER:'true', VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture_only_not_a_real_key_000',
    ARNITE_AVATAR_POOLER_HOST:'aws-0-ap-northeast-1.pooler.supabase.com', ARNITE_AVATAR_WORKER_PASSWORD:'x'.repeat(40),
    ARNITE_AVATAR_POOLER_CA:'-----BEGIN CERTIFICATE-----\nRklYVFVSRQ==\n-----END CERTIFICATE-----',
    ARNITE_AVATAR_ORIGIN:'https://www.arnite.me',
    ARNITE_AVATAR_BLOB_STORE_ID:'store_Testabc1234',BLOB_STORE_ID:'store_Testabc1234',
  }
  assert.equal(providerFromEnv(base),null)
  const cleanup=cleanupProviderFromEnv(base)
  assert.deepEqual(Object.keys(cleanup),['cleanupDaily'])
  assert.equal(typeof cleanup.cleanupDaily,'function')
  assert.equal(cleanupProviderFromEnv({...base,ARNITE_AVATAR_SUPABASE_SERVICE_KEY:'sb_secret_fixture_only_not_a_real_key_000'}),null)
  assert.equal(cleanupProviderFromEnv({...base,ARNITE_AVATAR_WORKER_PASSWORD:undefined}),null)
  assert.equal(cleanupProviderFromEnv({...base,ARNITE_AVATAR_SCOPED_WORKER:'false'}),null)
  assert.equal(cleanupProviderFromEnv({...base,ARNITE_AVATAR_CLEANUP_ENABLED:'false'}),null)
  assert.equal(cleanupProviderFromEnv({...base,VERCEL_ENV:'preview'}),null)
  assert.equal(cleanupProviderFromEnv({...base,BLOB_READ_WRITE_TOKEN:'no'}),null)
})

test('500 KB Blob mode retains natural small sizes and strips metadata without forced upscaling',async()=>{
 const input=await sharp({create:{width:32,height:19,channels:3,background:'#315578'}}).png().toBuffer()
 const actual=await encodeProfilePhoto(input,'png',500_000),meta=await sharp(actual).metadata()
 assert.equal(meta.width,19);assert.equal(meta.height,19);assert.equal(meta.format,'webp')
 assert.ok(actual.length<=500_000);assert.equal(meta.exif,undefined);assert.equal(meta.xmp,undefined)
 const old=await encodeProfilePhoto(input,'png'),legacy=await sharp(old).metadata()
 assert.equal(legacy.width,256);assert.equal(legacy.height,256);assert.ok(old.length<=50_000)
})

test('private Blob v3 adapter strictly caps data at 500000 bytes and remains private/immutable',async()=>{
 const key='avatars/v1/00000000-0000-4000-8000-000000000001.webp',storeId='store_Testabc1234'
 const url='https://testabc1234.private.blob.vercel-storage.com/'+key
 const meta={pathname:key,url,contentType:'image/webp'}
 let put=0
 const storage=makePrivateAvatarStorage(storeId,{
  put:async(path,bytes,opts)=>{put++;assert.equal(path,key);assert.equal(bytes.length,500000);assert.equal(opts.access,'private');assert.equal(opts.allowOverwrite,false);return meta},
  get:async()=>({statusCode:200,blob:{...meta,size:500001},stream:new Response(new Uint8Array([1])).body}),
  del:async()=>{}
 },500000)
 await storage.put(key,Buffer.alloc(500000))
 await assert.rejects(storage.put(key,Buffer.alloc(500001)))
 await assert.rejects(storage.read(key))
 assert.equal(put,1)
})
