import { describe, expect, it } from 'vitest'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import type { SceneFrame } from './scene'
import { planScene, sceneAt } from './scenePlan'
import { looksSame } from './unchanged'

const picture = { width: 1920, height: 1080, draw: () => undefined }
const meta = (over: Partial<RecordingMeta['project']> = {}): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00Z', durationSec: 20, status: 'complete',
    screen: { width: 1920, height: 1080, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: {
    version: 1, clock: 'seconds-since-record-start',
    events: [
      { t: 0, type: 'move', x: 300, y: 300 }, { t: 5, type: 'move', x: 300, y: 300 }, ...Array.from({ length: 10 }, (_, i) => ({ t: 5.05 + i * 0.05, type: 'move', x: 360 + i * 60, y: 330 + i * 30 })),
      { t: 8, type: 'click', x: 900, y: 600, button: 'left' }, { t: 8.1, type: 'move', x: 900, y: 600 }
    ]
  },
  project: { ...defaultProjectFile(), ...over }
} as RecordingMeta)

const at = (m: RecordingMeta, cam = false) => {
  const plan = planScene(m, { out: { width: 1920, height: 1080 }, webcam: cam ? { width: 640, height: 480 } : null })
  return (t: number): SceneFrame => sceneAt(plan, t, picture, cam ? picture : null)
}

describe('looksSame', () => {
  it('is true while nothing happens', () => {
    const scene = at(meta())
    expect(looksSame(scene(1), scene(3))).toBe(true)
    expect(looksSame(scene(18), scene(19.9))).toBe(true)
  })

  it('sees when something is hidden', () => {
    const scene = at(meta({ hidden: [{ id: 'a', start: 2, end: 4, x: 10, y: 10, w: 100, h: 20 }] }))
    expect(looksSame(scene(1), scene(3))).toBe(false)
    expect(looksSame(scene(2.5), scene(3))).toBe(true)
    expect(looksSame(scene(3), scene(4.5))).toBe(false)
  })

  it('sees the pointer move, the camera zoom and the whole click effect', () => {
    const scene = at(meta())
    expect(looksSame(scene(5.2), scene(5.22))).toBe(false)
    for (let t = 8; t < 8.45; t += 1 / 60) expect(looksSame(scene(t), scene(t + 1 / 60))).toBe(false)
    // somewhere before the click the camera moves in
    expect(looksSame(scene(1), scene(8.6))).toBe(false)
  })

  it('adds up slow movement when compared with the last picture that was drawn', () => {
    const base = at(meta())(1)
    const shifted = (dx: number): SceneFrame => ({ ...base, view: { ...base.view, x: base.view.x + dx } })
    expect(looksSame(base, shifted(0.02))).toBe(true)
    expect(looksSame(base, shifted(0.2))).toBe(false)
  })

  it('sees the next caption word and the camera bubble move', () => {
    const words = [{ text: 'one', startSec: 1, endSec: 1.4 }, { text: 'two', startSec: 1.5, endSec: 2 }]
    const scene = at(meta({ captions: { enabled: true, segments: [{ id: 'a', startSec: 1, endSec: 2, text: 'one two', words }] } }))
    expect(looksSame(scene(1.1), scene(1.2))).toBe(true)
    expect(looksSame(scene(1.2), scene(1.6))).toBe(false)
    expect(looksSame(scene(0.5), scene(1.2))).toBe(false)
    const f = at(meta(), true)(1)
    expect(looksSame(f, { ...f, webcam: { picture, rect: { ...f.webcam!.rect, x: f.webcam!.rect.x - 0.01 } } })).toBe(false)
  })

  it('sees screen and camera change places', () => {
    const scene = at(meta({ views: [{ start: 0, end: 3, view: 'face' }, { start: 14, end: 20, view: 'side' }] }), true)
    expect(looksSame(scene(1), scene(1.5))).toBe(true)
    expect(looksSame(scene(1), scene(4))).toBe(false)
    expect(looksSame(scene(3), scene(3.02))).toBe(false)
    expect(looksSame(scene(16), scene(18))).toBe(true)
  })
})
