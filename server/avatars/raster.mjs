// Pre-decoder structural checks. A successfully parsed container is NOT a decoded image.
// The configured decoder must still recognize the format, cap decoded pixels and re-encode.
export const MAX_PIXELS = 16_000_000
const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10])
const JPEG_SOFS = new Set([0xc0,0xc1,0xc2])
const formatFromDeclaredType = new Map([
  ['jpg:image/jpeg','jpeg'], ['jpeg:image/jpeg','jpeg'],
  ['png:image/png','png'], ['webp:image/webp','webp'],
])

const dimensions = (width,height) => Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
  width > 0 && height > 0 && width * height <= MAX_PIXELS
const crc32 = (b, start, end) => {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) {
    crc ^= b[i]
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function png(b) {
  if (!b.subarray(0,8).equals(PNG_SIGNATURE)) return false
  let cursor = 8, header = false, pixels = false
  while (cursor + 12 <= b.length) {
    const size = b.readUInt32BE(cursor), end = cursor + 12 + size
    if (end > b.length) return false
    const kind = b.toString('ascii',cursor+4,cursor+8)
    if (!/^[A-Za-z]{4}$/u.test(kind) || crc32(b,cursor+4,end-4) !== b.readUInt32BE(end-4)) return false
    if (!header) {
      if (kind !== 'IHDR' || size !== 13 || !dimensions(b.readUInt32BE(cursor+8),b.readUInt32BE(cursor+12))) return false
      header = true
    } else if (kind === 'IHDR') return false
    if (['acTL','fcTL','fdAT'].includes(kind)) return false
    if (kind === 'IDAT') pixels = true
    if (kind === 'IEND') return size === 0 && pixels && end === b.length
    cursor = end
  }
  return false
}
function jpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return false
  let cursor = 2, scan = false, sawScan = false, sawFrame = false
  while (cursor < b.length) {
    if (scan && b[cursor] !== 0xff) { cursor++; continue }
    if (b[cursor++] !== 0xff) return false
    while (cursor < b.length && b[cursor] === 0xff) cursor++
    if (cursor >= b.length) return false
    const mark = b[cursor++]
    if (scan && (mark === 0 || (mark >= 0xd0 && mark <= 0xd7))) continue
    scan = false
    if (mark === 0xd9) return sawFrame && sawScan && cursor === b.length
    if (!(JPEG_SOFS.has(mark) || [0xc4,0xdb,0xdd,0xda,0xfe].includes(mark) || (mark >= 0xe0 && mark <= 0xef))) return false
    if (cursor + 2 > b.length) return false
    const size = b.readUInt16BE(cursor)
    if (size < 2 || cursor + size > b.length) return false
    if (JPEG_SOFS.has(mark)) {
      if (sawFrame || size < 8 || !dimensions(b.readUInt16BE(cursor+5),b.readUInt16BE(cursor+3))) return false
      sawFrame = true
    }
    if (mark === 0xda) {
      if (!sawFrame || size < 6) return false
      sawScan = true; scan = true
    }
    cursor += size
  }
  return false
}
function webp(b, output = false) {
  if (b.length < 20 || b.toString('ascii',0,4) !== 'RIFF' || b.toString('ascii',8,12) !== 'WEBP' ||
    b.readUInt32LE(4) !== b.length - 8) return false
  let cursor = 12, images = 0, canvas = null, frame = null
  while (cursor + 8 <= b.length) {
    const kind = b.toString('ascii',cursor,cursor+4), size = b.readUInt32LE(cursor+4)
    const end = cursor + 8 + size, next = end + (size & 1)
    if (next > b.length || (size & 1 && b[end] !== 0)) return false
    if (!['VP8X','VP8 ','VP8L','ALPH','ICCP','EXIF','XMP '].includes(kind) || size === 0) return false
    if (output && ['ICCP','EXIF','XMP '].includes(kind)) return false
    if (kind === 'VP8X') {
      if (cursor !== 12 || size !== 10 || (b[cursor+8] & 2)) return false
      canvas = [1+b.readUIntLE(cursor+12,3),1+b.readUIntLE(cursor+15,3)]
      if (!dimensions(...canvas)) return false
    }
    if (kind === 'VP8 ') {
      if (size < 10 || b[cursor+8] & 1 || !b.subarray(cursor+11,cursor+14).equals(Buffer.from([0x9d,0x01,0x2a]))) return false
      frame = [b.readUInt16LE(cursor+14)&0x3fff,b.readUInt16LE(cursor+16)&0x3fff]
      images++
    } else if (kind === 'VP8L') {
      if (size < 5 || b[cursor+8] !== 0x2f) return false
      const bits = b.readUInt32LE(cursor+9)
      frame = [1+(bits&0x3fff),1+((bits>>>14)&0x3fff)]
      if (bits>>>29) return false
      images++
    }
    if (frame && !dimensions(...frame)) return false
    cursor = next
  }
  return images === 1 && cursor === b.length && frame &&
    (!canvas || canvas[0] === frame[0] && canvas[1] === frame[1]) &&
    (!output || (frame[0] === frame[1] && (output==='small' ? frame[0]<=256 : frame[0]===256)))
}
export function validateRasterContainer(input, extension, mime) {
  if (!Buffer.isBuffer(input) || input.length > 1_000_000 || input.length < 12) return null
  const type = formatFromDeclaredType.get(extension + ':' + mime)
  if (!type) return null
  const valid = type === 'jpeg' ? jpeg(input) : type === 'png' ? png(input) : webp(input)
  return valid ? type : null
}

// Private storage accepts only the encoder's 256px raster, never metadata-bearing bytes.
export const validateWebpOutput = (input,maximum=50_000) => [50_000,500_000].includes(maximum) && Buffer.isBuffer(input) && input.length <= maximum && Boolean(webp(input,maximum===500_000?'small':true))
