import { describe, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile, type Mark, type ProjectFile, type TextOnTop } from '../recording/types'
import { bufferPicture, createRasterizer } from './frameRenderer'
import { arrowTo, outside } from './marks'
import type { Picture } from './scene'
import { planScene, sceneAt } from './scenePlan'
import { cornerOf, layoutText } from './texts'
import { looksSame } from './unchanged'

const W = 640
const H = 360
const plain = (r: number, g: number, b: number): Picture => {
  const data = new Uint8Array(W * H * 4)
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i)
  return bufferPicture({ width: W, height: H, data })
}
const gray = plain(128, 128, 128)
const words = (o: Partial<TextOnTop> = {}): TextOnTop => ({ id: 't', text: 'Hello there', look: 'label', x: 0.5, y: 0.2, start: 5, end: 10, ...o })
const mark = (o: Partial<Mark> = {}): Mark => ({ id: 'm', kind: 'box', x: 200, y: 100, w: 120, h: 60, start: 5, end: 10, ...o })
const meta = (project: Partial<ProjectFile>): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-01-01T00:00:00Z', durationSec: 20, screen: { width: W, height: H, scaleFactor: 1 },
    files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [] },
  project: { ...defaultProjectFile(), background: { color: '#0000ff', paddingPx: 0, cornerRadiusPx: 0, backdrop: 'solid' }, ...project }
})
const draw = (project: Partial<ProjectFile>, t = 7) => {
  const data = createRasterizer(W, H)(sceneAt(planScene(meta(project), { out: { width: W, height: H } }), t, gray))
  return (x: number, y: number): number[] => [...data.slice((y * W + x) * 4, (y * W + x) * 4 + 3)]
}
const different = (at: (x: number, y: number) => number[], x0: number, y0: number, x1: number, y1: number): number => {
  let n = 0
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (at(x, y).some((v) => Math.abs(v - 128) > 20)) n++
  return n
}

describe('words on top', () => {
  it('are where they were put, only for their time', () => {
    const seen = draw({ texts: [words()] })
    expect(different(seen, 220, 50, 420, 95)).toBeGreaterThan(1500)
    expect(different(seen, 0, 150, W, H)).toBe(0)
    expect(different(draw({ texts: [words()] }, 4), 0, 0, W, H)).toBe(0)
  })

  it('on a card cover the video', () => {
    const seen = draw({ texts: [words({ look: 'card' })] })
    expect(seen(5, 5)).toEqual([0, 0, 255])
    expect(different(seen, 200, 150, 440, 210)).toBeGreaterThan(1000)
  })

  it('are broken into lines, get smaller when one word is too long, and never leave the picture', () => {
    const out = { width: 1000, height: 600 }
    const measure = (s: string, size: number): number => s.length * size * 0.5
    expect(layoutText(words({ text: 'one two\nthree' }), out, measure).lines).toEqual(['one two', 'three'])
    const long = layoutText(words({ text: 'word '.repeat(40).trim() }), out, measure)
    expect(long.lines.length).toBeGreaterThan(2)
    expect(long.lines.join(' ')).toBe('word '.repeat(40).trim())
    for (const l of [long, layoutText(words({ text: 'x'.repeat(200) }), out, measure), layoutText(words({ text: 'many words '.repeat(18), look: 'card', size: 3 }), out, measure)]) {
      expect(l.w).toBeLessThanOrEqual(1000)
      expect(l.h).toBeLessThanOrEqual(600)
    }
    expect(cornerOf({ x: 0, y: 1 }, 200, 50, out)).toEqual({ x: 18, y: 532 })
  })

  it('go with their moment when something is cut, and vanish with it', () => {
    const plan = (t: TextOnTop) => planScene(meta({ texts: [t] }), { out: { width: W, height: H }, timeline: makeTimelineMap([{ start: 2, end: 4 }], 20) }).texts
    expect(plan(words())[0]!.start).toBeCloseTo(3)
    expect(plan(words({ start: 2.1, end: 3.9 }))).toEqual([])
  })
})

describe('marks', () => {
  it('frame their place and leave it as it is', () => {
    const seen = draw({ marks: [mark()] })
    expect(seen(260, 130)).toEqual([128, 128, 128])
    expect(different(seen, 180, 85, 340, 100)).toBeGreaterThan(100)
    expect(different(seen, 400, 0, W, H)).toBe(0)
  })

  it('move and grow with the zoom', () => {
    const seen = draw({ marks: [mark()], zooms: [{ id: 'z', startSec: 5, endSec: 10, center: { x: 260, y: 130 }, scale: 2, added: true, still: true }] }, 8)
    // twice as large around the middle of the place: the frame that was at the left edge, 60 from it, is now 120 away
    expect(different(seen, 180, 150, 200, 200)).toBeGreaterThan(50)
    expect(different(seen, 215, 135, 425, 225)).toBe(0)
  })

  it('make everything else darker, also with two that touch', () => {
    const one = draw({ marks: [mark({ kind: 'spotlight' })] })
    expect(one(260, 130)).toEqual([128, 128, 128])
    expect(one(20, 20)[0]).toBeLessThan(60)
    const two = draw({ marks: [mark({ kind: 'spotlight' }), mark({ id: 'n', kind: 'spotlight', x: 280, y: 130 })] })
    expect(two(300, 145)).toEqual([128, 128, 128])
    expect(two(390, 180)).toEqual([128, 128, 128])
    expect(two(20, 20)).toEqual(one(20, 20))
  })

  it('point from where there is room', () => {
    const screen = { width: W, height: H }
    for (const [x, y] of [[0, 0], [600, 0], [0, 330], [600, 330]] as const) {
      const { from, dir } = arrowTo({ x, y, w: 40, h: 30 }, screen)
      const tail = { x: from.x + dir.x * 100, y: from.y + dir.y * 100 }
      expect(tail.x).toBeGreaterThan(0)
      expect(tail.x).toBeLessThan(W)
      expect(tail.y).toBeGreaterThan(0)
      expect(tail.y).toBeLessThan(H)
    }
    expect(different(draw({ marks: [mark({ kind: 'arrow' })] }), 0, 0, W, H)).toBeGreaterThan(150)
  })

  it('leave no gap between the parts that get darker', () => {
    const parts = outside({ x: 0, y: 0, w: 100, h: 100 }, [{ x: 10, y: 10, w: 30, h: 30 }, { x: 20, y: 20, w: 50, h: 50 }])
    const at = (x: number, y: number): number => parts.filter((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h).length
    for (let x = 0; x < 100; x += 3) for (let y = 0; y < 100; y += 3) expect(at(x, y)).toBe((x >= 10 && x < 40 && y >= 10 && y < 40) || (x >= 20 && x < 70 && y >= 20 && y < 70) ? 0 : 1)
  })

  it('make a picture different from the one before only while they come and go', () => {
    const plan = planScene(meta({ texts: [words()], marks: [mark()] }), { out: { width: W, height: H } })
    const at = (t: number) => sceneAt(plan, t, gray)
    expect(looksSame(at(4), at(5.05))).toBe(false)
    expect(looksSame(at(5.05), at(5.1))).toBe(false)
    expect(looksSame(at(6), at(7))).toBe(true)
  })
})
