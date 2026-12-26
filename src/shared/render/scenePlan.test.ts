import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import { contentRect } from './scene'
import { appOutputSize, PORTRAIT, planScene, sceneAt } from './scenePlan'

const screen = { width: 1920, height: 1080, scaleFactor: 1 }
const meta: RecordingMeta = {
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00Z', durationSec: 10, status: 'complete', screen,
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 0, type: 'move', x: 900, y: 500 }] },
  project: defaultProjectFile()
}
const picture = { width: 1280, height: 720, draw: () => undefined }

describe('planScene', () => {
  it('draws captions and pointer bigger in a vertical video than in a wide one', () => {
    const wide = planScene(meta, { out: appOutputSize(screen, '16:9') })
    const tall = planScene(meta, { out: appOutputSize(screen, '9:16'), aspect: '9:16' })
    expect(tall.style.captionFontPx * tall.uiScale).toBeGreaterThan(wide.style.captionFontPx * wide.uiScale * 1.3)
    expect(tall.style.cursorScalePx * tall.uiScale).toBeGreaterThan(wide.style.cursorScalePx * wide.uiScale * 1.3)
  })

  it('keeps vertical captions clear of the webcam', () => {
    const out = appOutputSize(screen, '9:16')
    const plan = planScene(meta, { out, aspect: '9:16', webcam: picture })
    const { webcam } = sceneAt(plan, 5, picture, picture)
    const c = contentRect(out, PORTRAIT, plan.style.paddingPx * plan.uiScale)
    const captionBottom = c.y + c.h - plan.style.captionBottomMarginPx * plan.uiScale
    expect(webcam).not.toBeNull()
    expect(captionBottom).toBeLessThan(c.y + webcam!.rect.y * c.h)
  })

  it('reuses cached camera and bubble paths across pure visual style edits', () => {
    const out = appOutputSize(screen, '16:9')
    const a = planScene(meta, { out, webcam: picture })
    const b = planScene(
      { ...meta, project: { ...meta.project, background: { ...meta.project.background, cornerRadiusPx: 40, color: '#112233' } } },
      { out, webcam: picture }
    )
    expect(b.path).toBe(a.path)
    expect(b.bubble).toBe(a.bubble)
    expect(b.glasses).toBe(a.glasses)
  })

  it('keeps the paths while the margin is dragged, and they are what a fresh plan has', () => {
    const out = appOutputSize(screen, '16:9')
    const zoomed = { ...meta, project: { ...meta.project, zooms: [{ id: 'z', startSec: 2, endSec: 6, center: { x: 1700, y: 900 }, scale: 2, still: true, added: true }] } }
    const wide = (paddingPx: number): RecordingMeta => ({ ...zoomed, project: { ...zoomed.project, background: { ...zoomed.project.background, paddingPx } } })
    const first = planScene(wide(0), { out, webcam: picture })
    for (const px of [1, 37, 120]) {
      const plan = planScene(wide(px), { out, webcam: picture })
      expect(plan.bubble).toBe(first.bubble)
      const fresh = planScene({ ...wide(px), events: { ...meta.events, events: [...meta.events.events] } }, { out, webcam: picture })
      expect(plan.bubble).toEqual(fresh.bubble)
      expect(plan.path).toEqual(fresh.path)
    }
  })

  it('plans anew when the camera is moved', () => {
    const out = appOutputSize(screen, '16:9')
    const a = planScene(meta, { out, webcam: picture })
    const b = planScene({ ...meta, project: { ...meta.project, cameraMoves: [{ start: 2, end: 8, corner: 'tl' }] } }, { out, webcam: picture })
    expect(sceneAt(b, 5, picture, picture).webcam!.rect.x).toBeLessThan(sceneAt(a, 5, picture, picture).webcam!.rect.x)
  })
})
