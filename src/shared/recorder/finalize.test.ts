import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeMediaInfo, resolveFfmpegPath } from '../ffmpeg'
import { decodeAudioPcm } from '../audio/decode'
import { effectiveCameraPath, effectiveZoomSegments, zoomBlocks } from '../planner/projectEdits'
import { plannedViews } from '../planner/viewPlanner'
import { cameraAt } from '../planner/zoomPlanner'
import type { RecordingMeta } from '../recording/io'
import { sanitizeProject } from '../recording/project'
import { applyMarks, applyMistakes, applyTopics, applyViews, applyZooms, CAPTURE_FILES, dropHiddenActions, eventsOnVideoClock, finalizeCapture, parseCapturedEvents, writeCaptureInfo, zoomMoves } from './finalize'

const T0 = 1_800_000_000_000
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zoomies-finalize-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ff = (...args: string[]): void => {
  execFileSync(resolveFfmpegPath(), ['-y', '-loglevel', 'error', ...args])
}
const video = (sec: number, file: string = CAPTURE_FILES.video): void =>
  ff('-f', 'lavfi', '-i', `testsrc2=s=320x180:r=30:d=${sec}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30',
    join(dir, file))
/** silence with a loud beep from `at` to `at + 0.2` seconds */
const beep = (file: string, at: number, sec: number): void =>
  ff('-f', 'lavfi', '-i', `aevalsrc='between(t,${at},${at + 0.2})*0.8*sin(6000*t)':s=48000:d=${sec}`, '-c:a', 'libopus', join(dir, file))
const beepTime = async (file: string): Promise<number> => {
  const { samples, sampleRate } = await decodeAudioPcm(resolveFfmpegPath(), join(dir, file), 48000)
  return samples.findIndex((s) => Math.abs(s) > 6000) / sampleRate
}
const log = (events: object[]): void =>
  writeFileSync(join(dir, CAPTURE_FILES.events), events.map((e) => JSON.stringify(e)).join('\n') + '\n')

describe('finalizeCapture', () => {
  it('lines up tracks that started at different moments', async () => {
    video(4)
    // both beeps happened 2.0 s after the first video frame
    beep('mic.part.webm', 1.6, 4) // microphone started 0.4 s late
    beep('system.part.webm', 2.3, 5) // system audio started 0.3 s early
    log([
      { at: T0 - 500, type: 'move', x: 5, y: 6 },
      { at: T0 + 2000, type: 'click', x: 50, y: 60, button: 'left' },
      { at: T0 + 9000, type: 'move', x: 1, y: 1 }
    ])
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30,
      mic: { file: 'mic.part.webm', startedAtMs: T0 + 400 },
      systemAudio: { file: 'system.part.webm', startedAtMs: T0 - 300 }
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest).toMatchObject({ status: 'complete', screen: { width: 320, height: 180 }, fps: 30 })
    expect(meta.manifest.durationSec).toBeCloseTo(4, 1)
    expect(Math.abs((await beepTime('mic.wav')) - 2)).toBeLessThan(0.02)
    expect(Math.abs((await beepTime('system.wav')) - 2)).toBeLessThan(0.02)
    expect(meta.events.events).toEqual([
      { t: 0, type: 'move', x: 5, y: 6 },
      { t: 2, type: 'click', x: 50, y: 60, button: 'left' }
    ])
    for (const f of [CAPTURE_FILES.video, CAPTURE_FILES.info, CAPTURE_FILES.events, 'mic.part.webm']) {
      expect(existsSync(join(dir, f))).toBe(false)
    }
  }, 60000)

  it('ends the recording where it was asked to', async () => {
    video(3)
    beep('mic.part.webm', 1, 3)
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 1500, scaleFactor: 1, fps: 30,
      mic: { file: 'mic.part.webm', startedAtMs: T0 }
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest.durationSec).toBe(1.5)
    expect(probeMediaInfo(resolveFfmpegPath(), join(dir, 'mic.wav')).durationSec).toBeCloseTo(1.5, 1)
  }, 60000)

  it('keeps the time after the last change on the screen', async () => {
    video(2) // nothing changed any more after two seconds
    beep('mic.part.webm', 4, 5)
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 5000, scaleFactor: 1, fps: 30,
      mic: { file: 'mic.part.webm', startedAtMs: T0 }
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest.durationSec).toBe(5)
    expect(Math.abs((await beepTime('mic.wav')) - 4)).toBeLessThan(0.02)
  }, 60000)

  it('recovers a capture of an older version, which had another file name', async () => {
    video(2, 'video.part.mkv')
    log([{ at: T0 + 1500, type: 'typing' }])
    await writeCaptureInfo(dir, { version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30 })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest.durationSec).toBeCloseTo(2, 1)
    expect(meta.events.events).toHaveLength(1)
    expect(existsSync(join(dir, 'video.part.mkv'))).toBe(false)
  }, 60000)

  it('recovers a capture that was cut off mid-write', async () => {
    video(6)
    beep('mic.part.webm', 1, 6)
    for (const f of [CAPTURE_FILES.video, 'mic.part.webm']) truncateSync(join(dir, f), Math.floor(statSync(join(dir, f)).size * 0.6))
    log([{ at: T0 + 1000, type: 'click', x: 1, y: 2, button: 'left' }])
    writeFileSync(join(dir, CAPTURE_FILES.events), readFileSync(join(dir, CAPTURE_FILES.events), 'utf8') + '{"at":18000000')
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30,
      mic: { file: 'mic.part.webm', startedAtMs: T0 }
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest.status).toBe('complete')
    expect(meta.manifest.durationSec).toBeGreaterThan(2)
    expect(meta.manifest.durationSec).toBeLessThan(6)
    expect(Math.abs((await beepTime('mic.wav')) - 1)).toBeLessThan(0.02)
    expect(meta.events.events).toHaveLength(1)
  }, 60000)

  it('turns zooms made while recording into zooms of the editor, before the automatic ones', async () => {
    video(12)
    const click = (sec: number) => ({ at: T0 + sec * 1000, type: 'click', x: 40, y: 40, button: 'left' })
    log([click(5), click(9)])
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 12000, scaleFactor: 1, fps: 30,
      zooms: [{ fromMs: T0 + 3000, toMs: T0 + 6500, x: 0.75, y: 0.5, still: true }]
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    const [own, later, ...rest] = effectiveZoomSegments(meta)
    expect(own).toMatchObject({ start: 2.5, end: 6.5, x: 240, y: 90, zoom: 2, still: true })
    expect(later!.actionT0).toBeCloseTo(9) // the click at 5 s happened during the user's own zoom
    expect(rest).toEqual([])
  }, 60000)

  it('makes no automatic zooms when they were switched off, and can bring them back', async () => {
    video(8)
    log([{ at: T0 + 4000, type: 'click', x: 40, y: 40, button: 'left' }])
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 8000, scaleFactor: 1, fps: 30, autoZoom: false,
      motion: { speed: 'quick', blur: 0.5 }
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.project.motion).toEqual({ speed: 'quick', blur: 0.5 })
    expect(effectiveZoomSegments(meta)).toEqual([])
    const { autoZoom: _, ...project } = meta.project
    expect(effectiveZoomSegments({ ...meta, project })).toHaveLength(1)
  }, 60000)

  it('makes no automatic zooms after the user took over, and can bring them back', async () => {
    video(8)
    log([{ at: T0 + 5000, type: 'click', x: 40, y: 40, button: 'left' }])
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 8000, scaleFactor: 1, fps: 30, autoUntilMs: T0 + 2000,
      zooms: [{ fromMs: T0 + 1000, toMs: T0 + 2000, x: 0.5, y: 0.5, scale: 3 }]
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(effectiveZoomSegments(meta).map((z) => z.zoom)).toEqual([3])
    expect(zoomBlocks(meta).filter((b) => b.disabled)).toHaveLength(1)
  }, 60000)

  it('keeps the partial files when the video is unusable', async () => {
    writeFileSync(join(dir, CAPTURE_FILES.video), 'not a video')
    await writeCaptureInfo(dir, { version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30 })
    await expect(finalizeCapture(dir, resolveFfmpegPath())).rejects.toThrow(/cannot be read/)
    expect(existsSync(join(dir, CAPTURE_FILES.video))).toBe(true)
  })
})

describe('captured events', () => {
  it('ignores a half-written last line', () => {
    expect(parseCapturedEvents('{"at":1,"type":"typing"}\n{"at":2,"ty')).toEqual([{ at: 1, type: 'typing' }])
  })

  it('sorts events and drops the ones outside the recording', () => {
    const events = eventsOnVideoClock([{ at: 3000, type: 'typing' }, { at: 1500, type: 'typing' }, { at: 99000, type: 'typing' }], 1000, 5)
    expect(events.map((e) => e.t)).toEqual([0.5, 2])
  })
})

describe('marks made while recording', () => {
  it('goes straight from one zoom to the next without overlap, and drops one that was hardly there', () => {
    const at = { x: 0.5, y: 0.5 }
    const zooms = [
      { fromMs: T0 + 3000, toMs: T0 + 6000, ...at }, { fromMs: T0 + 6000, toMs: T0 + 9000, ...at },
      { fromMs: T0 + 12000, toMs: T0 + 12300, ...at }, { fromMs: T0 + 12300, ...at }
    ]
    const p = applyZooms(sanitizeProject({}), { zooms }, T0, 20, { width: 100, height: 100 })
    expect(p.zooms.map((z) => [z.id, z.startSec, z.endSec])).toEqual([['live-0', 2.5, 5.15], ['live-1', 5.5, 9], ['live-3', 11.8, 20]])
  })
  it('is as close as the user was, and goes closer without going out in between', () => {
    const zooms = [{ fromMs: T0 + 3000, toMs: T0 + 6000, x: 0.5, y: 0.5, scale: 1.5 }, { fromMs: T0 + 6000, toMs: T0 + 9000, x: 0.5, y: 0.5, scale: 3 }]
    const project = applyZooms(sanitizeProject({}), { zooms }, T0, 20, { width: 100, height: 100 })
    const path = effectiveCameraPath({
      manifest: { durationSec: 20, screen: { width: 100, height: 100, scaleFactor: 1 } }, events: { events: [] }, project
    } as unknown as RecordingMeta)
    expect(cameraAt(path, 5).zoom).toBeCloseTo(1.5)
    expect(cameraAt(path, 8).zoom).toBeCloseTo(3)
    for (let t = 5; t < 8; t += 1 / 60) expect(cameraAt(path, t + 1 / 60).zoom).toBeGreaterThanOrEqual(cameraAt(path, t).zoom - 1e-6)
  })
  const empty = sanitizeProject({})
  it('begins after the countdown and cuts out pauses, all of it as edits', () => {
    const p = applyMarks(empty, { beginAtMs: T0 + 3000, pauses: [{ fromMs: T0 + 10000, toMs: T0 + 15000 }, { fromMs: T0 + 18000 }] }, T0, 20)
    expect(p.trim).toEqual({ start: 3, end: 20 })
    expect(p.cuts).toEqual([{ start: 10, end: 15 }, { start: 18, end: 20 }])
  })
  it('keeps everything when it was stopped during the countdown', () => {
    expect(applyMarks(empty, { beginAtMs: T0 + 3000 }, T0, 3.2).trim).toBeUndefined()
  })
  it('ignores clicks in the parts that are left out, but follows the pointer', () => {
    const p = applyMarks(empty, { beginAtMs: T0 + 3000 }, T0, 20)
    const events = [{ t: 1, type: 'click', x: 1, y: 1, button: 'left' }, { t: 2, type: 'move', x: 2, y: 2 }, { t: 4, type: 'click', x: 3, y: 3, button: 'left' }] as const
    expect(dropHiddenActions([...events], p).map((e) => e.t)).toEqual([2, 4])
  })
})

describe('views chosen while recording', () => {
  it('become views chosen by hand, without those only passed on the way', () => {
    const p = applyViews(sanitizeProject({}), {
      autoViews: true,
      views: [{ atMs: T0 - 500, view: 'face' }, { atMs: T0 + 4000, view: 'side' }, { atMs: T0 + 4300, view: 'screen' }, { atMs: T0 + 9000, view: null }, { atMs: T0 + 12000, view: 'side' }]
    }, T0, 20)
    expect(p.autoViews).toBe(true)
    expect(p.views).toEqual([{ start: 0, end: 4, view: 'face' }, { start: 4.3, end: 9, view: 'screen' }, { start: 12, end: 20, view: 'side' }])
    expect(applyViews(sanitizeProject({}), {}, T0, 20)).toEqual(sanitizeProject({}))
  })

  it('turns topics into chapters', () => {
    const topics = [{ atMs: T0 + 2000, title: 'Hello' }, { atMs: T0 + 8000, title: 'Demo' }, { atMs: T0 + 30000, title: 'After the end' }]
    expect(applyTopics(sanitizeProject({}), { topics }, T0, 20).chapters).toEqual([{ at: 2, title: 'Hello' }, { at: 8, title: 'Demo' }])
    expect(applyTopics(sanitizeProject({}), {}, T0, 20)).toEqual(sanitizeProject({}))
  })

  it('count only when there is a camera; when much of the screen changed is noted either way', async () => {
    video(3) // a test picture that never stands still
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + 5000, scaleFactor: 1, fps: 30, autoViews: true, views: [{ atMs: T0, view: 'face' }]
    })
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.project).not.toHaveProperty('views')
    expect(meta.project).not.toHaveProperty('autoViews')
    expect(meta.manifest.busy).toEqual([{ start: 0, end: 3 }])
    expect(existsSync(join(dir, 'changes.tmp.txt'))).toBe(false)
  }, 60000)

  it('are kept with a camera, also after a crash', async () => {
    video(4)
    video(4, 'webcam.part.mkv')
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30, autoViews: true,
      views: [{ atMs: T0 + 1000, view: 'side' }], webcam: { file: 'webcam.part.mkv', startedAtMs: T0 }
    })
    const { project } = await finalizeCapture(dir, resolveFfmpegPath())
    expect(project.autoViews).toBe(true)
    expect(project.views).toEqual([{ start: 1, end: 4, view: 'side' }])
  }, 60000)
})

describe('a camera that was lost on the way', () => {
  const clip = (file: string, color: string, sec: number): void =>
    ff('-f', 'lavfi', '-i', `color=${color}:s=320x180:r=30:d=${sec}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(dir, file))
  const capture = (sec: number) => writeCaptureInfo(dir, {
    version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, endAtMs: T0 + sec * 1000, scaleFactor: 1, fps: 30, autoViews: true,
    webcam: { file: 'webcam.part.mkv', startedAtMs: T0 + 200 }
  })
  /** red and green of the camera at a moment of its file */
  const colorAt = (t: number): number[] => {
    const px = execFileSync(resolveFfmpegPath(), ['-loglevel', 'error', '-i', join(dir, 'webcam.mp4'), '-vf', `trim=end=${t},reverse`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 1e8 })
    return [...px.subarray(0, 2)]
  }

  it('goes on at the right moment after it was started again', async () => {
    video(8)
    clip('webcam.part.mkv', 'red', 2)
    writeFileSync(join(dir, `webcam.part.${T0 + 3000}.mkv`), '') // died at once
    clip(`webcam.part.${T0 + 5200}.mkv`, 'lime', 3)
    await capture(8)
    const { manifest } = await finalizeCapture(dir, resolveFfmpegPath())
    expect(manifest.webcamOffsetSec).toBe(0.2)
    expect(manifest).not.toHaveProperty('webcamEndSec')
    expect(probeMediaInfo(resolveFfmpegPath(), join(dir, 'webcam.mp4')).durationSec).toBeCloseTo(8, 0)
    expect(colorAt(4.8)[0]).toBeGreaterThan(200)
    expect(colorAt(5.2)[1]).toBeGreaterThan(200)
    expect(readdirSync(dir).filter((f) => f.includes('part') || f.includes('join'))).toEqual([])
  }, 60000)

  it('gives way to the screen when it never came back', async () => {
    video(8)
    clip('webcam.part.mkv', 'red', 2)
    await capture(12)
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest.webcamEndSec).toBeCloseTo(2.2, 1)
    expect(plannedViews({ ...meta, project: { ...meta.project, views: [{ start: 1, end: 9, view: 'face' }] } }, null).at(-1)).toMatchObject({ view: 'screen', end: 12 })
  }, 60000)
})

describe('a recording of the camera alone', () => {
  const clip = (sec: number): void =>
    ff('-f', 'lavfi', '-i', `color=red:s=320x180:r=30:d=${sec}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(dir, 'webcam.part.mkv'))
  const info = (end?: number) => writeCaptureInfo(dir, {
    version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30, cameraOnly: true, autoViews: true, ...(end ? { endAtMs: T0 + end * 1000 } : {}),
    webcam: { file: 'webcam.part.mkv', startedAtMs: T0 }, mic: { file: 'mic.part.webm', startedAtMs: T0 }
  })

  it('has an empty screen as long as the recording, and shows only the face', async () => {
    clip(12)
    beep('mic.part.webm', 1, 12)
    await info(11.5)
    const meta = await finalizeCapture(dir, resolveFfmpegPath())
    expect(meta.manifest).toMatchObject({ cameraOnly: true, durationSec: 11.5, webcamOffsetSec: 0, screen: { width: 1920, height: 1080 }, files: { webcam: 'webcam.mp4', micAudio: 'mic.wav' } })
    expect(probeMediaInfo(resolveFfmpegPath(), join(dir, 'video.mp4')).durationSec).toBeGreaterThan(9)
    expect(plannedViews({ ...meta, project: { ...meta.project, views: [{ start: 1, end: 9, view: 'screen' }] } }, null)).toEqual([{ start: 0, end: 11.5, view: 'face', own: false }])
    expect(readdirSync(dir).filter((f) => f.includes('part') || f.includes('tmp'))).toEqual([])
  }, 60000)

  it('can be recovered after a crash, and says what is wrong when there is nothing', async () => {
    clip(7)
    beep('mic.part.webm', 1, 7)
    await info()
    expect((await finalizeCapture(dir, resolveFfmpegPath())).manifest.durationSec).toBeCloseTo(7, 0)
    rmSync(dir, { recursive: true })
    dir = mkdtempSync(join(tmpdir(), 'zoomies-finalize-'))
    await info()
    await expect(finalizeCapture(dir, resolveFfmpegPath())).rejects.toThrow('camera video')
  }, 60000)
})

describe('zoomMoves', () => {
  it('is the time in which the camera goes in and out because the user said so', () => {
    const zooms = [{ fromMs: T0 + 5000, toMs: T0 + 30000, x: 0.5, y: 0.5 }, { fromMs: T0 + 59500, x: 0.5, y: 0.5 }]
    expect(zoomMoves({ zooms }, T0, 60)).toEqual([{ start: 4.5, end: 6 }, { start: 29.5, end: 31 }, { start: 59, end: 60 }])
    expect(zoomMoves({}, T0, 60)).toEqual([])
  })
})

describe('the mistake key', () => {
  it('cuts the attempt before it, keeps its clicks, and remembers the moment', async () => {
    video(8)
    // talking from 0.5 to 1.5 and from 3 to 5, the key at 5.5, and once more from 6.5 on
    ff('-f', 'lavfi', '-i', "aevalsrc='(between(t,0.5,1.5)+between(t,3,5)+between(t,6.5,7.5))*0.6*sin(3000*t)':s=48000:d=8", '-c:a', 'libopus', join(dir, 'mic.part.webm'))
    log([{ at: T0 + 4000, type: 'click', x: 50, y: 60, button: 'left' }])
    await writeCaptureInfo(dir, {
      version: 1, createdAt: '2026-01-01T00:00:00.000Z', startedAtMs: T0, scaleFactor: 1, fps: 30,
      mic: { file: 'mic.part.webm', startedAtMs: T0 }, mistakes: [T0 + 5500]
    })
    const { project, events } = await finalizeCapture(dir, resolveFfmpegPath())
    expect(project.mistakes).toEqual([5.5])
    expect(project.cuts).toHaveLength(1)
    expect(project.cuts![0]!.start).toBeCloseTo(2.88, 1)
    expect(project.cuts![0]!.end).toBeCloseTo(5.5, 2)
    expect(events.events).toHaveLength(1)
  }, 60000)

  it('only remembers the moment when there is no voice, and none from the countdown', () => {
    const start = sanitizeProject({ trim: { start: 3, end: 20 } })
    expect(applyMistakes(start, { mistakes: [T0 + 2000, T0 + 9000, T0 + 30000] }, T0, 20, null)).toEqual({ ...start, mistakes: [9] })
    expect(applyMistakes(start, { mistakes: [T0 + 9000] }, T0, 20, []).cuts).toEqual([{ start: 3, end: 9 }])
    expect(applyMistakes(start, {}, T0, 20, [])).toBe(start)
  })
})
