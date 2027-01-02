import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { decodeAudioPcm } from '../shared/audio/decode'
import { makeTimelineMap } from '../shared/audio/silence'
import { resolveFfmpegPath } from '../shared/ffmpeg'
import type { RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import { makeSound } from '../shared/render/finish'
import { saveTake } from './narration'
import { VideoPlans } from './plans'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zoomies-take-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it('preserves a plan take across edits, filming and reopening, without changing which plan is next', async () => {
  const open = () => new VideoPlans(join(dir, 'plans.json'), () => {})
  const plans = open()
  const { added } = await plans.change({ add: [{ title: 'Short', topics: '# Intro' }] }, null)
  const id = added[0]!
  const file = 'narration-01234567-89ab-cdef-0123-456789abcdef.webm'
  await plans.setTake(id, file)
  expect(plans.get().next).toBeNull()
  await plans.change({ film_next: id }, null)
  plans.begin()
  await plans.finish('rec-1')
  await plans.change({ change: [{ id, topics: '# Hook' }] }, null)
  expect(open().get().plans[0]?.take).toBe(file)
  expect((await plans.setTake(id, null)).old).toBe(file)
  expect(plans.get().plans[0]?.take).toBeUndefined()
  await expect(plans.setTake(id, '../bad.webm')).rejects.toThrow()
})

it('creates a standalone plan when recording a voiceover without choosing one', async () => {
  const plans = new VideoPlans(join(dir, 'plans.json'), () => {})
  const file = 'narration-01234567-89ab-cdef-0123-456789abcdef.webm'
  const list = await plans.createWithTake('Quick Short VO', file)
  expect(list.plans).toHaveLength(1)
  expect(list.plans[0]).toMatchObject({ title: 'Quick Short VO', take: file, state: 'planned' })
})

it('rejects invalid files and prevents paths outside the recording', async () => {
  await expect(saveTake(dir, new Uint8Array(4))).rejects.toThrow()
  expect(sanitizeProject({ narration: { file: '../other.webm' } }).narration).toBeUndefined()
})

it.each([false, true])('adds a take after cuts, with original audio = %s', async (original) => {
  const ffmpeg = resolveFfmpegPath()
  const tone = (file: string, duration: number) =>
    execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=480:duration=${duration}`, join(dir, file)])
  tone('take.webm', 0.4)
  if (original) tone('computer.wav', 3)
  const file = await saveTake(dir, await readFile(join(dir, 'take.webm')))
  const project = sanitizeProject({ narration: { file, start: 0.5, gain: 1 }, audio: { system: 0 } })
  expect(project.narration).toEqual({ file, start: 0.5, gain: 1 })
  const meta = { manifest: { durationSec: 3, files: original ? { systemAudio: 'computer.wav' } : {} }, project } as RecordingMeta
  const timeline = makeTimelineMap([{ start: 0.2, end: 1.2 }], 3)
  const output = join(dir, 'out.m4a')
  await makeSound({ ffmpeg, recordingDir: dir, meta, timeline }, output)
  const { samples } = await decodeAudioPcm(ffmpeg, output, 48000)
  expect(samples.length / 48000).toBeCloseTo(2, 1)
  const peak = (t: number) => Math.max(...samples.slice(t * 48000, (t + 0.1) * 48000))
  expect(peak(0.3)).toBeLessThan(20)
  expect(peak(0.6)).toBeGreaterThan(500)
  expect(peak(1)).toBeLessThan(20)
})
