import type { SceneFrame } from './scene'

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
