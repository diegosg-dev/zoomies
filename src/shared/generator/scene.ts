import type { CaptionWord, RecordedEvent, Rect, ScreenSize } from '../recording/types'
import { mulberry32 } from './prng'

export interface SceneSpec {
  screen: ScreenSize
  durationSec: number
  seed: number
}

export interface ScriptedWindow {
  id: string
  title: string
  showFrom: number
  showTo: number
  bounds: Rect
  color: string
}

export interface ScriptedScene {
  events: RecordedEvent[]
  windows: ScriptedWindow[]
  /** scripted "speech" for the fake transcriber: deterministic words with timings */
  speech: CaptionWord[]
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000

/**
 * A made-up "desktop session": two windows that appear at scripted times and
 * a mouse that travels between click spots (two clustered pairs plus one
 * isolated click), scrolls once and "types" twice. Deterministic per seed.
 * The same windows drive the ffmpeg overlays in generate.ts, so the video
 * and events.json describe the same session.
 */
export function scriptScene(spec: SceneSpec): ScriptedScene {
  const { screen, durationSec: D } = spec
  const rnd = mulberry32(spec.seed)
  const W = screen.width
  const H = screen.height

  const windows: ScriptedWindow[] = [
    {
      id: 'win-editor',
      title: 'editor - demo.ts',
      showFrom: round3(D * 0.08),
      showTo: round3(D * 0.58),
      bounds: { x: Math.round(W * 0.06), y: Math.round(H * 0.1), w: Math.round(W * 0.56), h: Math.round(H * 0.72) },
      color: '0x27354f'
    },
    {
      id: 'win-browser',
      title: 'localhost:5173 - demo',
      showFrom: round3(D * 0.52),
      showTo: round3(D * 0.98),
      bounds: { x: Math.round(W * 0.3), y: Math.round(H * 0.16), w: Math.round(W * 0.64), h: Math.round(H * 0.68) },
      color: '0x3d2f52'
    }
  ]

  const spots = [
    { t: D * 0.2, x: W * 0.28 + rnd() * 40, y: H * 0.45 + rnd() * 30 },
    { t: D * 0.32, x: W * 0.3 + rnd() * 40, y: H * 0.5 + rnd() * 30 },
    { t: D * 0.66, x: W * 0.62 + rnd() * 60, y: H * 0.55 + rnd() * 40 },
    { t: D * 0.88, x: W * 0.18 + rnd() * 30, y: H * 0.72 + rnd() * 20 }
  ].map((s) => ({ t: round3(s.t), x: Math.round(s.x), y: Math.round(s.y) }))

  const events: RecordedEvent[] = []
  for (const w of windows) {
    events.push({ t: w.showFrom, type: 'window', id: w.id, title: w.title, bounds: w.bounds })
  }

  let prev = { t: 0.1, x: W / 2, y: H / 2 }
  events.push({ t: round3(prev.t), type: 'move', x: Math.round(prev.x), y: Math.round(prev.y) })
  const travel = (from: { t: number; x: number; y: number }, to: { t: number; x: number; y: number }): void => {
    const steps = Math.max(2, Math.round((to.t - from.t) * 30))
    for (let i = 1; i <= steps; i++) {
      const u = i / steps
      const e = u * u * (3 - 2 * u)
      events.push({
        t: round3(from.t + (to.t - from.t) * u),
        type: 'move',
        x: Math.round(from.x + (to.x - from.x) * e),
        y: Math.round(from.y + (to.y - from.y) * e)
      })
    }
  }
  for (const spot of spots) {
    const arrive = { t: Math.max(prev.t + 0.3, spot.t - 0.25), x: spot.x, y: spot.y }
    travel(prev, arrive)
    events.push({ t: spot.t, type: 'down', x: spot.x, y: spot.y, button: 'left' })
    events.push({ t: round3(spot.t + 0.06), type: 'up', x: spot.x, y: spot.y, button: 'left' })
    events.push({ t: round3(spot.t + 0.08), type: 'click', x: spot.x, y: spot.y, button: 'left' })
    prev = { t: spot.t + 0.1, x: spot.x, y: spot.y }
  }
  events.push({ t: round3(D * 0.72), type: 'scroll', x: Math.round(W * 0.6), y: Math.round(H * 0.5), dx: 0, dy: -480 })
  // privacy: typing is recorded only as "typing happened at t", never which keys
  events.push({ t: round3(D * 0.26), type: 'typing' })
  events.push({ t: round3(D * 0.8), type: 'typing' })

  // keep every event inside the recording, even for very short durations
  for (const e of events) {
    if (e.t > D) e.t = D
    if (e.t < 0) e.t = 0
  }
  events.sort((a, b) => a.t - b.t)

  // scripted speech: three utterances spread over the recording, words ~0.3 s
  // each with small gaps, so grouping, karaoke and SRT mapping all have real
  // material to work with. Deterministic per seed. Only ever written into
  // GENERATED recordings (speech.json) — never recorded from a real mic.
  const utterances = [
    { at: D * 0.12, words: ['welcome', 'back', 'to', 'the', 'channel'] },
    { at: D * 0.45, words: ['let', 'me', 'show', 'you', 'this', 'trick'] },
    { at: D * 0.78, words: ['thanks', 'for', 'watching'] }
  ]
  const speech: CaptionWord[] = []
  for (const u of utterances) {
    let t = u.at + rnd() * 0.1
    for (const w of u.words) {
      if (t >= D - 0.15) break
      const dur = 0.22 + rnd() * 0.16
      speech.push({ text: w, startSec: round3(t), endSec: round3(Math.min(D, t + dur)) })
      t += dur + 0.05 + rnd() * 0.08
    }
  }
  return { events, windows, speech }
}
