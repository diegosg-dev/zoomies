import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { measureLoudness } from '../audio/decode'
import { activityTimes, timelineFromLoudness, type TimelineMap } from '../audio/silence'
import { voiceWish } from '../audio/voice'
import { voiceSound } from '../audio/voiceFile'
import { parseWav } from '../audio/wav'
import { captionsInVideo, captionsToSrt } from '../captions/captions'
import { chapterMetadata, finishedChapters } from '../edit/chapters'
import { volumeFormula, type SoundTrack } from '../edit/volumes'
import type { RecordingMeta } from '../recording/io'
import { movingByItself } from '../screen/alive'
import { audioMixGraph, MIX_RATE, PcmCutter } from './audioMix'

/** The parts of an export that happen outside the picture. Node only. */

/** Decide the silence cuts of a recording. Preview and export both use this result. */
export async function planCuts(ffmpeg: string, recordingDir: string, meta: RecordingMeta, fps = 30): Promise<TimelineMap | null> {
  const file = meta.manifest.files.micAudio ?? meta.manifest.files.systemAudio
  if (!file || !existsSync(join(recordingDir, file))) return null
  return timelineFromLoudness(await measureLoudness(ffmpeg, join(recordingDir, file), 16000), meta.manifest.durationSec, {
    fps,
    activity: [...activityTimes(meta.events.events), ...(meta.manifest.shown ?? []), ...(meta.layout ? movingByItself(meta.layout, meta.events.events) : [])]
  })
}

export interface SoundOptions {
  ffmpeg: string
  recordingDir: string
  meta: RecordingMeta
  timeline: TimelineMap | null
}

export interface FinishOptions extends SoundOptions {
  /** the encoded picture, without sound */
  videoPath: string
  outPath: string
  captions: boolean
  /** the finished soundtrack if it was made ahead; null = the video has none */
  sound?: string | null
}

/** Resolves when the process ends well, rejects with what it printed otherwise. */
function finished(proc: ChildProcess, what: string): Promise<void> {
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => (err += d.toString()))
  return new Promise((res, rej) => {
    proc.on('error', rej)
    proc.on('close', (code) => (code === 0 ? res() : rej(new Error(`${what} failed (exit ${code}): ${err.trim()}`))))
  })
}

const lengthOf = (o: SoundOptions): string => (o.timeline ? o.timeline.durationNew : o.meta.manifest.durationSec).toFixed(3)

async function channelsOf(path: string): Promise<number> {
  const file = await open(path, 'r')
  try {
    const head = Buffer.alloc(4096)
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    return parseWav(head.subarray(0, bytesRead), (await file.stat()).size).channels
  } finally {
    await file.close()
  }
}

/**
 * Make the soundtrack: mix all tracks, cut what is left out, encode. It does
 * not need the picture, so the app does it while the picture is being made.
 * Resolves with the file, or null if the recording has no sound.
 */
export async function makeSound(o: SoundOptions, outPath: string, signal?: AbortSignal): Promise<string | null> {
  const { files, durationSec } = o.meta.manifest
  const { audio, volumes } = o.meta.project
  const voice = await voiceSound(o.ffmpeg, o.recordingDir, o.meta, voiceWish(audio))
  const tracks: Array<{ path: string; gain: number; formula: string | null }> = []
  const all: Array<{ name: SoundTrack; file: string | null }> = [{ name: 'mic', file: voice?.file ?? files.micAudio }, { name: 'system', file: files.systemAudio }]
  for (const { name, file } of all) {
    const path = file && join(o.recordingDir, file)
    if (path && existsSync(path)) tracks.push({ path, gain: (audio?.[name] ?? 1) * ((await channelsOf(path)) === 1 ? Math.SQRT2 : 1), formula: volumeFormula(volumes, name) })
  }
  const take = o.meta.project.narration && existsSync(join(o.recordingDir, o.meta.project.narration.file)) ? o.meta.project.narration : undefined
  if (tracks.length === 0 && !take) return null
  // Feed silence through the same cutter for projects recorded without audio.
  const inputs = tracks.length > 0 ? tracks.flatMap((t) => ['-i', t.path]) : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
  // Narration was recorded against the finished picture, so mix it after cutting.
  const narration = take ? [
    '-f', 'matroska', '-i', join(o.recordingDir, take.file),
    '-filter_complex', `[1:a]aresample=${MIX_RATE},aformat=channel_layouts=mono,volume=${take.gain},pan=stereo|c0=c0|c1=c0,adelay=${Math.round(take.start * MIX_RATE)}S:all=1[n];[0:a][n]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=1[out]`,
    '-map', '[out]'
  ] : []
  signal?.throwIfAborted()
  const mixer = spawn(
    o.ffmpeg,
    ['-hide_banner', '-loglevel', 'error', ...inputs,
      '-filter_complex', audioMixGraph(tracks.length || 1, durationSec, tracks.length ? tracks.map((t) => t.gain) : [1], tracks.length ? tracks.map((t) => t.formula) : [null]), '-map', '[aout]', '-f', 's16le', 'pipe:1'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  const encoder = spawn(
    o.ffmpeg,
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(MIX_RATE), '-ac', '2', '-i', 'pipe:0', ...narration,
      '-c:a', 'aac', '-b:a', '192k', '-t', lengthOf(o), outPath],
    { windowsHide: true }
  )
  const stop = (): void => {
    mixer.kill()
    encoder.kill()
  }
  signal?.addEventListener('abort', stop, { once: true })
  const cutter = new PcmCutter(o.timeline)
  const mixed = finished(mixer, 'mixing the sound')
  const saved = finished(encoder, 'saving the sound')
  const feed = pipeline(
    mixer.stdout,
    new Transform({ transform: (chunk: Buffer, _enc, done) => done(null, cutter.push(chunk)) }),
    encoder.stdin
  ).catch((e: NodeJS.ErrnoException) => {
    // the encoder stops reading once the sound is long enough; anything that
    // really went wrong is reported by the processes themselves
    if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e
  })
  try {
    await Promise.all([saved, feed])
    // killed by the closed pipe when the encoder had enough: not a failure
    await mixed.catch((e: Error) => {
      if (mixer.exitCode !== null && !/pipe/i.test(e.message)) throw e
    })
    return outPath
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
    await Promise.allSettled([mixed, saved])
  }
}

/**
 * Add the soundtrack to a finished picture and write the captions file. The
 * video appears under its final name only once it is complete, so a crash or a
 * full disk never leaves a broken file that looks like a finished one.
 */
export async function finishExport(o: FinishOptions): Promise<{ srtPath: string | null }> {
  const { meta } = o
  const partial = `${o.outPath}.partial.mp4`
  const ownSound = `${o.videoPath}.sound.m4a`
  const about = `${o.videoPath}.chapters.txt`
  const chapters = finishedChapters(meta.project.chapters ?? [], o.timeline, meta.manifest.durationSec)
  try {
    const sound = o.sound === undefined ? await makeSound(o, ownSound) : o.sound
    if (chapters.length > 0) await writeFile(about, chapterMetadata(chapters, Number(lengthOf(o))), 'utf8')
    await finished(spawn(o.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error', '-i', o.videoPath, ...(sound ? ['-i', sound] : []), ...(chapters.length > 0 ? ['-f', 'ffmetadata', '-i', about] : []),
      '-map', '0:v', ...(sound ? ['-map', '1:a'] : []), ...(chapters.length > 0 ? ['-map_chapters', sound ? '2' : '1'] : []),
      '-c', 'copy', '-t', lengthOf(o), '-movflags', '+faststart', partial
    ], { windowsHide: true }), 'saving the video')
    await rename(partial, o.outPath)
  } finally {
    await Promise.all([rm(partial, { force: true }), rm(ownSound, { force: true }), rm(about, { force: true })])
  }

  if (!o.captions) return { srtPath: null }
  const srt = captionsToSrt(captionsInVideo(meta.project.captions?.segments ?? [], o.timeline?.unheard ?? []), o.timeline?.toNew)
  if (srt.length === 0) return { srtPath: null }
  const srtPath = o.outPath.replace(/\.mp4$/i, '') + '.srt'
  await writeFile(srtPath, srt, 'utf8')
  return { srtPath }
}
