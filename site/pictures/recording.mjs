/** What is said and done in the recording of scene.ts, and the files the app keeps for it. */
const say = (start, line, each = 0.32) => line.split(' ').map((text, i) => ({ text, startSec: start + i * each, endSec: start + (i + 1) * each - 0.04 }))
export const SEC = 40
export const LINES = [
  say(0.5, 'So this is the ball, um, the thing'),
  say(4.2, 'This is the ball machine.'),
  say(6.2, 'I press install.'),
  say(8.4, 'Now it puts the balls in.'),
  say(21.4, 'And this is your key.'),
  say(24.2, 'Copy it,', 0.4),
  say(26.2, 'and keep it to yourself.'),
  say(31.4, 'That’s it. Ready.', 0.45),
  say(33.6, 'And now you throw it.', 0.34),
  say(36.6, 'Good dog.', 0.4)
]
const WORDS = LINES.flat()
export const loudAt = (t) => (WORDS.some((w) => t >= w.startSec && t < w.endSec) ? 0.35 + 0.65 * Math.abs(Math.sin(t * 21) * Math.cos(t * 7.3 + 1)) : 0)

const STOPS = [
  { t: 0, x: 900, y: 660 }, { t: 5.6, x: 900, y: 660 }, { t: 7.2, x: 372, y: 570, click: true }, { t: 8, x: 420, y: 640 }, { t: 9.5, x: 640, y: 640 },
  { t: 22.4, x: 640, y: 640 }, { t: 24.8, x: 1172, y: 420, click: true }, { t: 26, x: 1150, y: 470 }, { t: 32.4, x: 1150, y: 470 },
  { t: 34.4, x: 400, y: 490, click: true }, { t: 35.4, x: 420, y: 590 }, { t: SEC - 0.2, x: 420, y: 590 }
]
export function events() {
  const out = [{ t: 0, type: 'move', x: STOPS[0].x, y: STOPS[0].y }]
  for (let i = 1; i < STOPS.length; i++) {
    const [a, b] = [STOPS[i - 1], STOPS[i]]
    const n = a.x === b.x && a.y === b.y ? 0 : Math.round((b.t - a.t) * 30)
    for (let k = 1; k <= n; k++) {
      const u = (k / n) ** 2 * (3 - (2 * k) / n)
      out.push({ t: a.t + ((b.t - a.t) * k) / n, type: 'move', x: Math.round(a.x + (b.x - a.x) * u), y: Math.round(a.y + (b.y - a.y) * u) })
    }
    if (b.click) out.push({ t: b.t, type: 'click', x: b.x, y: b.y, button: 'left' })
  }
  return { version: 1, clock: 'seconds-since-record-start', events: out }
}
export const manifest = () => ({
  version: 1, app: 'zoomies', createdAt: '2026-12-28T15:11:00.000Z', durationSec: SEC, status: 'complete',
  screen: { width: 1600, height: 900, scaleFactor: 1 }, fps: 10,
  files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: 'webcam.mp4', events: 'events.json' }
})
export const WAIT = { start: 11, end: 20.8, rate: 4 }
export const project = (more) => ({
  version: 1, zooms: [], cutSilences: true, title: 'How to set up a ball machine',
  background: { color: '#5b5fd9', paddingPx: 48, cornerRadiusPx: 20, backdrop: 'wallpaper', wallpaper: 'ember' },
  webcamBubble: { enabled: true, corner: 'br' },
  captions: { enabled: true, segments: LINES.map((words, i) => ({ id: `c${i}`, startSec: words[0].startSec, endSec: words.at(-1).endSec, text: words.map((w) => w.text).join(' '), words })) },
  // the first try, back to the pause before it, as the mistake key does it
  mistakes: [3.4], cuts: [{ start: 0, end: 3.4 }],
  ...more
})
