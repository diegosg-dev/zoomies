import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import type { RecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import { makeSound } from '../render/finish'
import { decodeAudioPcm } from './decode'
import { VoiceMeter, voiceOf } from './voice'
import { voiceSound } from './voiceFile'

const ffmpeg = resolveFfmpegPath()
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'zoomies-voice-')) })
afterEach(() => rm(dir, { recursive: true, force: true }))

const LENGTH = 6.013 // not a whole number of the filter's pieces
/** something like vowels, on and off, over the noise of a fan */
const record = (voice: number, fan: number): void => {
  const say = `${voice}*lt(mod(t\\,1.2)\\,0.8)*(sin(2*PI*140*t)+0.7*sin(2*PI*280*t)+0.6*sin(2*PI*700*t)+0.4*sin(2*PI*1120*t))*(0.7+0.3*sin(2*PI*5*t))/3`
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `aevalsrc=${say}:s=48000:d=${LENGTH}`, '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=${fan}:seed=3:r=48000:d=${LENGTH}`,
    '-filter_complex', 'amix=2:normalize=0', '-ac', '1', '-c:a', 'pcm_s16le', join(dir, 'mic.wav')])
}
const meta = (audio?: { mic?: number; clean?: boolean; even?: boolean }): RecordingMeta => ({
  manifest: { createdAt: 'x', durationSec: LENGTH, screen: { width: 640, height: 360, scaleFactor: 1 }, files: { micAudio: 'mic.wav', systemAudio: null, webcam: null, video: 'v', events: 'e' } },
  events: { version: 1, clock: 'seconds-since-record-start', events: [] }, project: { ...defaultProjectFile(), ...(audio ? { audio } : {}) }
}) as unknown as RecordingMeta
const samples = async (file: string): Promise<Int16Array> => (await decodeAudioPcm(ffmpeg, join(dir, file), 48000)).samples
const lufs = (s: Int16Array): number => {
  const m = new VoiceMeter()
  m.push(s)
  return voiceOf(m.result()).lufs
}
/** how loud it is in the middle of the pauses */
const pauses = (s: Int16Array): number => {
  let [sum, n] = [0, 0]
  for (let k = 1; k < 4; k++) for (let i = Math.round((k * 1.2 + 1) * 48000); i < (k * 1.2 + 1.15) * 48000; i++) { sum += s[i]! ** 2; n++ }
  return 10 * Math.log10(sum / n + 1e-9)
}

it('takes a fan away, evens the voice, keeps length and time, and does it once', async () => {
  record(0.1, 0.02)
  const before = await samples('mic.wav')
  const recorded = await readFile(join(dir, 'mic.wav'))
  const voice = (await voiceSound(ffmpeg, dir, meta(), { clean: true, even: true }))!
  expect(voice.cleaned).toBe(true)
  const after = await samples(voice.file)
  expect(after.length).toBe(before.length)
  expect(lufs(after)).toBeCloseTo(-19, 0)
  // against the voice, which became louder
  expect(pauses(after) - lufs(after)).toBeLessThan(pauses(before) - lufs(before) - 6)
  expect(await readFile(join(dir, 'mic.wav'))).toEqual(recorded)

  await writeFile(join(dir, voice.file), 'still the same file')
  expect(await voiceSound(ffmpeg, dir, meta(), { clean: true, even: true })).toEqual(voice)
  expect(await readFile(join(dir, voice.file), 'utf8')).toBe('still the same file')
  // another choice replaces it, nothing piles up
  const other = (await voiceSound(ffmpeg, dir, meta(), { clean: false, even: true }))!
  expect(other.cleaned).toBe(false)
  expect((await readdir(dir)).sort()).toEqual(['mic.wav', other.file.replace('.wav', '.json'), other.file].sort())
}, 60000)

it('never ends with a bang: the last piece of the filter is not a whole one', async () => {
  record(0.1, 0.02)
  const { file } = (await voiceSound(ffmpeg, dir, meta(), { clean: true, even: false }))!
  const [before, after] = [await samples('mic.wav'), await samples(file)]
  const top = (s: Int16Array): number => s.slice(-960).reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  expect(top(after)).toBeLessThanOrEqual(top(before) * 1.2)
}, 60000)

it('leaves the sound of a quiet room as it is', async () => {
  record(0.3, 0.00002)
  const voice = (await voiceSound(ffmpeg, dir, meta(), { clean: true, even: false }))!
  expect(voice.cleaned).toBe(false)
  expect(await samples(voice.file)).toEqual(await samples('mic.wav'))
}, 60000)

it('has nothing to do without a microphone or when it is all switched off', async () => {
  record(0.1, 0.02)
  expect(await voiceSound(ffmpeg, dir, meta(), { clean: false, even: false })).toBeNull()
  const none = meta()
  none.manifest.files.micAudio = null
  expect(await voiceSound(ffmpeg, dir, none, { clean: true, even: true })).toBeNull()
})

it('exports the voice as loud as the preview plays it', async () => {
  record(0.1, 0)
  const o = { ffmpeg, recordingDir: dir, timeline: null }
  await makeSound({ ...o, meta: meta({ clean: false, even: false }) }, join(dir, 'raw.m4a'))
  await makeSound({ ...o, meta: meta() }, join(dir, 'made.m4a'))
  // decoded to one channel, which is what the preview sends to each loudspeaker
  expect(lufs(await samples('raw.m4a'))).toBeCloseTo(lufs(await samples('mic.wav')), 0)
  expect(lufs(await samples('made.m4a'))).toBeCloseTo(-19, 0)
}, 60000)
