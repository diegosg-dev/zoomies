import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { makeTimelineMap } from '../audio/silence'
import { resolveFfmpegPath } from '../ffmpeg'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import { finishExport } from './finish'

let dir = ''
afterEach(() => rm(dir, { recursive: true, force: true }))

it('writes the chapters into the video, moved by the cuts, with and without sound', async () => {
  dir = await mkdtemp(join(tmpdir(), 'zoomies-chapters-'))
  const ffmpeg = resolveFfmpegPath()
  const [picture, sound] = [join(dir, 'picture.mp4'), join(dir, 'sound.m4a')]
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x36:r=10:d=8', '-pix_fmt', 'yuv420p', picture])
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=8', '-c:a', 'aac', sound])
  const meta: RecordingMeta = {
    manifest: {
      version: 1, app: 'zoomies', createdAt: '2026-12-25T10:00:00Z', durationSec: 10, screen: { width: 64, height: 36, scaleFactor: 1 },
      files: { video: 'video.mp4', micAudio: null, systemAudio: null, webcam: null, events: 'events.json' }
    },
    events: { version: 1, clock: 'seconds-since-record-start', events: [] },
    project: { ...defaultProjectFile(), chapters: [{ at: 0, title: 'What; it = "is" #1' }, { at: 6, title: 'Schluß, 終わり' }] }
  }
  for (const s of [sound, null]) {
    const outPath = join(dir, `out-${s ? 'sound' : 'silent'}.mp4`)
    await finishExport({ ffmpeg, recordingDir: dir, meta, videoPath: picture, outPath, sound: s, timeline: makeTimelineMap([{ start: 2, end: 4 }], 10), captions: false, durationSec: 8, fps: 10, frames: 80 } as unknown as Parameters<typeof finishExport>[0])
    const seen = spawnSync(ffmpeg, ['-hide_banner', '-i', outPath], { encoding: 'utf8' }).stderr
    expect(seen).toMatch(/start 0\.0+, end 4\.0+/)
    expect(seen).toMatch(/start 4\.0+, end 8\.0+/)
    expect(seen).toContain('What; it = "is" #1')
    expect(seen).toContain('Schluß, 終わり')
    expect(/Audio: aac/.test(seen)).toBe(s !== null)
  }
})
