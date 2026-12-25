import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile, type Overlay } from '../recording/types'
import { bufferPicture, createRasterizer } from './frameRenderer'
import { overlaysAt, planOverlays } from './overlays'
import type { Picture } from './scene'
import { planScene, sceneAt } from './scenePlan'
import { looksSame } from './unchanged'

const plain = (r: number, g: number, b: number, a = 255, width = 320, height = 180): Picture => {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, a], i)
  return bufferPicture({ width, height, data })
}
const gray = plain(128, 128, 128)
const over = (o: Partial<Overlay> = {}): Overlay => ({ id: 'o1', file: 'a.png', kind: 'image', width: 320, height: 180, start: 5, end: 10, ...o })

const meta = (overlays: Overlay[], webcam = false): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00Z', durationSec: 20, screen: { width: 320, height: 180, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: webcam ? 'w' : null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [] },
  project: { ...defaultProjectFile(), background: { color: '#0000ff', paddingPx: 0, cornerRadiusPx: 0, backdrop: 'solid' }, overlays }
})
const out = { width: 320, height: 180 }
const draw = (o: Overlay, picture: Picture, t = 7, webcam: Picture | null = null) => {
  const plan = planScene(meta([o], webcam !== null), { out, webcam })
  const data = createRasterizer(320, 180)(sceneAt(plan, t, gray, webcam, null, () => picture))
  return (x: number, y: number): number[] => [...data.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 3)]
}

describe('pictures on top', () => {
  it('stay with their moment of the recording, and play on over a cut', () => {
    const cut = makeTimelineMap([{ start: 2, end: 4 }, { start: 6, end: 7 }], 20)
    const planned = planOverlays([over()], cut, 20)
    expect(planned[0]!.start).toBeCloseTo(3)
    expect(planned[0]!.end).toBeCloseTo(7)
    expect(overlaysAt(planned, 2.9)).toEqual([])
    expect(overlaysAt(planned, 5)[0]).toMatchObject({ alpha: 1 })
    expect(overlaysAt(planned, 5)[0]!.sec).toBeCloseTo(2) // the cut at 4 takes nothing away from it
    expect(overlaysAt(planned, 7)).toEqual([])
    expect(planOverlays([over({ start: 2.1, end: 3.9 })], cut, 20)).toEqual([])
  })

  it('fill the picture, or lie at their place', () => {
    const red = plain(255, 0, 0)
    expect(draw(over(), red)(3, 3)).toEqual([255, 0, 0])
    expect(draw(over(), red, 3)(3, 3)).toEqual([128, 128, 128])
    const card = draw(over({ place: { x: 0.25, y: 0.25, w: 0.2 } }), red)
    expect(card(80, 45)).toEqual([255, 0, 0])
    expect(card(240, 130)).toEqual([128, 128, 128])
  })

  it('come in softly', () => {
    const [r, g] = draw(over(), plain(255, 0, 0), 5.09)(100, 90)
    expect(r).toBeGreaterThan(150)
    expect(g).toBeGreaterThan(20)
  })

  it('of another shape stand on the background, and what can be seen through shows the video', () => {
    const tall = draw(over({ width: 90, height: 180 }), plain(255, 0, 0, 255, 90, 180))
    expect(tall(160, 90)).toEqual([255, 0, 0])
    expect(tall(10, 90)).toEqual([0, 0, 255])
    const [r, g] = draw(over({ transparent: true }), plain(255, 0, 0, 128))(10, 90)
    expect(r).toBeGreaterThan(180)
    expect(g).toBeGreaterThan(50)
    expect(g).toBeLessThan(80)
  })

  it('hide the small camera or leave it on top', () => {
    const face = plain(0, 255, 0, 255, 160, 120)
    const greens = (camera: boolean): number => {
      const at = draw(over(camera ? { camera } : {}), plain(255, 0, 0), 7, face)
      let n = 0
      for (let x = 0; x < 320; x += 4) for (let y = 0; y < 180; y += 4) if (at(x, y)[1]! > 200) n++
      return n
    }
    expect(greens(false)).toBe(0)
    expect(greens(true)).toBeGreaterThan(20)
  })

  it('make a picture different from the one before only while they come and go', () => {
    const plan = planScene(meta([over()]), { out })
    const red = plain(255, 0, 0)
    const at = (t: number) => sceneAt(plan, t, gray, null, null, () => red)
    expect(looksSame(at(4), at(5.05))).toBe(false)
    expect(looksSame(at(5.05), at(5.1))).toBe(false)
    expect(looksSame(at(6), at(7))).toBe(true)
  })
})
