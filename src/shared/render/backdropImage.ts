import type { Overlay } from '../recording/types'
import type { Picture, SceneFrame } from './scene'

const loaded = new Map<string, Promise<SceneFrame['backdropImage']>>()

/** Open the user's background picture from the recording's folder; null when it cannot be read. */
export function loadBackdrop(folder: string, file: string): Promise<SceneFrame['backdropImage']> {
  const url = folder + encodeURIComponent(file)
  let one = loaded.get(url)
  if (!one) {
    one = fetch(url)
      .then(async (r) => (r.ok ? createImageBitmap(await r.blob()) : null))
      .then((b) => b && { key: url, width: b.width, height: b.height, draw: (ctx, ...rect) => ctx.drawImage(b, ...rect) } satisfies SceneFrame['backdropImage'])
      .catch(() => null)
    loaded.clear() // one background at a time is enough memory
    loaded.set(url, one)
  }
  return one
}

/** The still pictures that lie on top of a video, by file. One that cannot be read is left out. */
export async function loadOverlayImages(folder: string, overlays: Overlay[]): Promise<{ pictures: Map<string, Picture>; dispose(): void }> {
  const pictures = new Map<string, Picture>()
  const bitmaps: ImageBitmap[] = []
  for (const file of new Set(overlays.filter((o) => o.kind === 'image').map((o) => o.file))) {
    const r = await fetch(folder + encodeURIComponent(file)).catch(() => null)
    const b = r?.ok ? await createImageBitmap(await r.blob()).catch(() => null) : null
    if (!b) {
      console.error(`${file} cannot be shown`)
      continue
    }
    bitmaps.push(b)
    pictures.set(file, { width: b.width, height: b.height, draw: (ctx, ...rect) => ctx.drawImage(b, ...rect) })
  }
  return { pictures, dispose: () => bitmaps.forEach((b) => b.close()) }
}
