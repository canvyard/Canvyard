import { MAX_WIDGET_COVER_BYTES, MAX_WIDGET_COVER_DIMENSION, MAX_WIDGET_COVER_SOURCE_BYTES } from '@canvyard/shared'

/** Decode locally and re-encode pixels, stripping filenames, EXIF, and other source metadata. */
export async function prepareWidgetCover(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG, or WebP image.')
  if (!file.size || file.size > MAX_WIDGET_COVER_SOURCE_BYTES) throw new Error('Choose an image up to 5 MiB.')
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => head[index] === byte)
  const jpeg = head[0] === 255 && head[1] === 216 && head[2] === 255
  const webp = String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WEBP'
  if (!(file.type === 'image/png' && png) && !(file.type === 'image/jpeg' && jpeg) && !(file.type === 'image/webp' && webp)) throw new Error('This file is not a valid PNG, JPEG, or WebP image.')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    try { await image.decode() } catch { throw new Error('Unable to read this image. Choose a different file.') }
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 20_000_000) throw new Error('Choose an image with at most 20 million pixels.')
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d')
    if (!context) throw new Error('Your browser could not prepare this image.')
    let scale = Math.min(1, MAX_WIDGET_COVER_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight))
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('Your browser could not prepare this image.')
      if (blob.size <= MAX_WIDGET_COVER_BYTES) return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1]!)
        reader.onerror = () => reject(new Error('Unable to read the prepared image.'))
        reader.readAsDataURL(blob)
      })
      scale *= 0.8
    }
    throw new Error('Unable to reduce this image to 2 MiB. Choose a smaller file.')
  } finally { URL.revokeObjectURL(url) }
}
