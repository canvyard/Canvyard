import { inflateSync } from 'node:zlib'
import { MAX_WIDGET_COVER_BYTES, MAX_WIDGET_COVER_DIMENSION } from '@canvyard/shared'
import { HttpError } from '../errors'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const invalid = () => new HttpError(400, 'Choose a valid PNG, JPEG, or WebP image using the cover picker.')
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
export function pngCrc(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** Validate bounded, non-interlaced canvas PNGs; retain only pixel-bearing chunks. */
export function parseWidgetCover(encoded: string): { png: Buffer; width: number; height: number } {
  if (encoded.length > 4 * Math.ceil(MAX_WIDGET_COVER_BYTES / 3)) throw new HttpError(413, 'The prepared cover must be at most 2 MiB.')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > MAX_WIDGET_COVER_BYTES) throw new HttpError(413, 'The prepared cover must be at most 2 MiB.')
  if (!bytes.length || bytes.toString('base64') !== encoded || !bytes.subarray(0, 8).equals(signature)) throw invalid()
  let offset = 8, width = 0, height = 0, channels = 0, ended = false, dataEnded = false
  const kept = [signature], data: Buffer[] = []
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw invalid()
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    if (end > bytes.length) throw invalid()
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (!/^[A-Za-z]{4}$/.test(type) || pngCrc(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw invalid()
    const payload = bytes.subarray(offset + 8, end - 4)
    if (offset === 8 && type !== 'IHDR') throw invalid()
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw invalid()
      width = payload.readUInt32BE(0); height = payload.readUInt32BE(4)
      channels = payload[9] === 6 ? 4 : payload[9] === 2 ? 3 : 0
      if (!width || !height || width > MAX_WIDGET_COVER_DIMENSION || height > MAX_WIDGET_COVER_DIMENSION || payload[8] !== 8 || !channels || payload[10] !== 0 || payload[11] !== 0 || payload[12] !== 0) throw invalid()
      kept.push(bytes.subarray(offset, end))
    } else if (type === 'IDAT') {
      if (dataEnded || !width) throw invalid()
      data.push(payload); kept.push(bytes.subarray(offset, end))
    } else if (type === 'IEND') {
      if (length !== 0 || !data.length || end !== bytes.length) throw invalid()
      kept.push(bytes.subarray(offset, end)); ended = true
    } else {
      // Disallow unknown critical chunks, animation, and non-canvas palette formats.
      if (type[0] === type[0]!.toUpperCase() || ['acTL', 'fcTL', 'fdAT'].includes(type)) throw invalid()
      if (data.length) dataEnded = true
    }
    offset = end
  }
  if (!ended) throw invalid()
  const stride = width * channels + 1, expected = stride * height
  try {
    const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected })
    if (pixels.length !== expected) throw invalid()
    for (let row = 0; row < height; row++) if (pixels[row * stride]! > 4) throw invalid()
  } catch { throw invalid() }
  return { png: Buffer.concat(kept), width, height }
}
