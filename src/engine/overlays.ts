import { loadOverlayImages } from '../shared/render/backdropImage'
import type { ShownOverlay } from '../shared/render/overlays'
import type { Picture } from '../shared/render/scene'
import { shownOverlays, type ScenePlan } from '../shared/render/scenePlan'
import { follow, openSource, type Source } from './render'

/** The pictures of what lies on top, for a row of moments. */
export interface OverlayReader {
  /** has everything ready that is on top at this moment; every moment once, in order */
  next(t: number): Promise<void>
  picture(shown: ShownOverlay): Picture | null
  /** which pictures of the videos these are */
  timestamps(): string
  close(): Promise<void>
}

export interface OpenOverlays {
  /** `moments`: seconds of the recording */
  read(moments: number[]): OverlayReader
  dispose(): void
}

export async function openOverlays(plan: ScenePlan, folder: string, software: boolean): Promise<OpenOverlays> {
  const all = plan.overlays.map((o) => o.overlay)
  const images = await loadOverlayImages(folder, all)
  const videos = new Map<string, Source>()
  for (const { file, kind } of all) {
    if (kind !== 'video' || videos.has(file)) continue
    const source = await openSource(folder + encodeURIComponent(file), software).catch((e: unknown) => {
      console.error(`${file} cannot be shown:`, e)
      return null
    })
    if (source) videos.set(file, source)
  }
  return {
    read(moments) {
      // only the moments at which each one is there: a video is not read before it is needed
      const times = new Map<string, { source: Source; at: number[] }>()
      for (const t of plan.overlays.length > 0 ? moments : []) {
        for (const { overlay, sec } of shownOverlays(plan, t)) {
          const source = videos.get(overlay.file)
          if (overlay.kind !== 'video' || !source) continue
          const one = times.get(overlay.id) ?? { source, at: [] }
          one.at.push(sec + 0.004)
          times.set(overlay.id, one)
        }
      }
      const readers = new Map([...times].map(([id, { source, at }]) => [id, follow(source, at)]))
      return {
        async next(t) {
          if (readers.size > 0) await Promise.all(shownOverlays(plan, t).map(({ overlay }) => readers.get(overlay.id)?.next()))
        },
        picture({ overlay }) {
          if (overlay.kind === 'image') return images.pictures.get(overlay.file) ?? null
          const r = readers.get(overlay.id)
          return r?.ready() ? r.picture : null
        },
        timestamps: () => [...readers.values()].map((r) => r.timestamp()).join(),
        close: async () => void (await Promise.all([...readers.values()].map((r) => r.close())))
      }
    },
    dispose() {
      images.dispose()
      for (const s of videos.values()) s.dispose()
    }
  }
}
