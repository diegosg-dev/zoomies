import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { ASPECTS, defaultProjectFile, type ProjectFile, type ViewRange } from '../recording/types'
import { bufferPicture, createRasterizer } from './frameRenderer'
import { layoutRects, viewShares } from './layout'
import { appOutputSize, planScene, sceneAt } from './scenePlan'

const solid = (r: number, g: number, b: number, width: number, height: number) => {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i)
  return bufferPicture({ width, height, data })
}
const screenPicture = solid(20, 200, 40, 320, 180)
const face = solid(220, 30, 30, 160, 90)
const views: ViewRange[] = [{ start: 0, end: 5, view: 'face' }, { start: 10, end: 15, view: 'side' }, { start: 15, end: 20, view: 'face' }]
const meta = (project: Partial<ProjectFile> = {}, screen = { width: 1920, height: 1080 }): RecordingMeta => ({
  manifest: {
    version: 1, app: 'punchin', createdAt: '2026-01-01T00:00:00Z', durationSec: 30, status: 'complete', screen: { ...screen, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [] },
  project: { ...defaultProjectFile(), background: { ...defaultProjectFile().background, backdrop: 'solid', color: '#0000ff' }, views, ...project }
})
const scenes = (m: RecordingMeta, aspect: ProjectFile['aspect'] = '16:9', size = 0.25) => {
  const full = appOutputSize(m.manifest.screen, aspect)
  const out = { width: Math.round(full.width * size), height: Math.round(full.height * size) }
  const plan = planScene(m, { out, aspect, webcam: { width: 1280, height: 720 } })
  return { out, plan, at: (t: number) => sceneAt(plan, t, screenPicture, face) }
}
/** share of the picture that is camera, screen and background */
const shares = (m: RecordingMeta, t: number, aspect?: ProjectFile['aspect']) => {
  const { out, at } = scenes(m, aspect)
  const px = createRasterizer(out.width, out.height)(at(t))
  const n = { face: 0, screen: 0, black: 0 }
  for (let i = 0; i < px.length; i += 4) {
    if (px[i]! > 180 && px[i + 1]! < 90) n.face++
    else if (px[i + 1]! > 150 && px[i]! < 90) n.screen++
    else if (px[i]! + px[i + 1]! + px[i + 2]! < 30) n.black++
  }
  const all = px.length / 4
  return { face: n.face / all, screen: n.screen / all, black: n.black / all }
}

describe('the three views', () => {
  it('show the face alone, the screen with the small camera, and both', () => {
    const alone = shares(meta(), 2)
    expect(alone.face).toBeGreaterThan(0.75)
    expect(alone.screen).toBe(0)
    const normal = shares(meta(), 7.5)
    expect(normal.screen).toBeGreaterThan(0.7)
    expect(normal.face).toBeLessThan(0.06)
    const both = shares(meta(), 12.5)
    expect(both.face).toBeGreaterThan(0.12)
    expect(both.screen).toBeGreaterThan(0.35)
  })

  it('never show a hole on the way from one to the next', () => {
    for (const backdrop of ['solid', 'blur'] as const) {
      const m = meta({ background: { ...defaultProjectFile().background, backdrop, color: '#0000ff' } })
      for (const change of [5, 10, 15, 20]) for (let d = -0.45; d <= 0.46; d += 0.15) expect(shares(m, change + d).black).toBeLessThan(0.002)
    }
  }, 60000)

  it('fit into every shape of video without touching, and without stretching the screen', () => {
    for (const screen of [{ width: 1920, height: 1080 }, { width: 3440, height: 1440 }, { width: 900, height: 1200 }, { width: 1000, height: 980 }]) {
      for (const aspect of ASPECTS) {
        const { out, at, plan } = scenes(meta({}, screen), aspect, 1)
        const { frame, sideScreen: s, sideFace: c } = plan.views!.rects
        for (const r of [frame, s, c]) {
          expect(r.x).toBeGreaterThanOrEqual(0)
          expect(r.y).toBeGreaterThanOrEqual(0)
          expect(r.x + r.w).toBeLessThanOrEqual(out.width)
          expect(r.y + r.h).toBeLessThanOrEqual(out.height)
          expect(Math.min(r.w, r.h)).toBeGreaterThan(100)
        }
        expect(s.x + s.w <= c.x || c.x + c.w <= s.x || s.y + s.h <= c.y || c.y + c.h <= s.y).toBe(true)
        const { view } = at(12.5)
        expect(Math.abs(view.w / view.h / (s.w / s.h) - 1)).toBeLessThan(0.01)
        expect(view.w).toBeLessThanOrEqual(screen.width * 1.01)
      }
    }
  })

  it('put the camera on the side where it rests', () => {
    const at = (corner: 'tl' | 'br') => layoutRects({ out: { width: 1920, height: 1080 }, frame: { x: 48, y: 48, w: 1824, h: 984 }, screenAspect: 16 / 9, reshaped: false, paddingPx: 48, uiScale: 1, corner })
    expect(at('br').sideFace.x).toBeGreaterThan(at('br').sideScreen.x)
    expect(at('tl').sideFace.x).toBeLessThan(at('tl').sideScreen.x)
  })
})

describe('changing the view', () => {
  it('moves without jumps, and only around the change', () => {
    const { at } = scenes(meta(), '16:9', 1)
    const place = (t: number) => at(t).layout?.webcam ?? null
    expect(at(7).layout).toBeNull()
    expect(at(3).layout).toMatchObject({ covered: true, still: true })
    expect(at(12).layout).toMatchObject({ covered: false, still: true, small: 0 })
    let before = place(4.6)!
    for (let t = 4.6; t < 5.44; t += 1 / 60) {
      const now = place(t)!
      expect(Math.abs(now.w - before.w)).toBeLessThan(80)
      expect(now.w).toBeLessThanOrEqual(before.w + 1e-6)
      before = now
    }
  })

  it('hides the move of the screen behind the face', () => {
    const stretches = views.map((v) => ({ ...v, own: true }))
    // before and after the middle of the face between "both" and the screen, nothing of the screen can be seen
    for (const t of [17.4, 17.6]) expect(viewShares([...stretches, { start: 20, end: 30, view: 'screen', own: false }], t, 0.9).face).toBe(1)
  })

  it('cuts at once when the camera is set to do so', () => {
    const { at } = scenes(meta({ motion: { speed: 'instant' } }))
    expect(at(4.99).layout).toMatchObject({ covered: true })
    expect(at(5.01).layout).toBeNull()
  })

  it('changes nothing in a video without other views', () => {
    const { plan, at } = scenes(meta({ views: undefined }))
    expect(plan.views).toBeNull()
    expect(at(3).layout).toBeNull()
  })

  it('shows the screen while the camera has no picture yet', () => {
    const { plan } = scenes(meta())
    expect(sceneAt(plan, 2, screenPicture, null)).toMatchObject({ layout: null, webcam: null })
  })
})
