import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { encodeProfilePhoto, providerFromEnv } from '../../docs/rollouts/arnite-avatar-provider.mjs'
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
