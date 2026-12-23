import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { decodeAudioPcm } from '../audio/decode'
import { activityTimes, buildTimelineMap, type TimelineMap } from '../audio/silence'
import { captionsToSrt } from '../captions/captions'
import type { RecordingMeta } from '../recording/io'
import { audioMixGraph, MIX_RATE, PcmCutter } from './audioMix'

/** The parts of an export that happen outside the picture. Node only. */

/** Decide the silence cuts of a recording. Preview and export both use this result. */
export async function planCuts(ffmpeg: string, recordingDir: string, meta: RecordingMeta, fps = 30): Promise<TimelineMap | null> {
  const file = meta.manifest.files.micAudio ?? meta.manifest.files.systemAudio
  if (!file || !existsSync(join(recordingDir, file))) return null
  const pcm = await decodeAudioPcm(ffmpeg, join(recordingDir, file), 16000)
  return buildTimelineMap(pcm.samples, pcm.sampleRate, meta.manifest.durationSec, {
    fps,
    activity: activityTimes(meta.events.events)
  })
}

export interface FinishOptions {
  ffmpeg: string
  recordingDir: string
  meta: RecordingMeta
  /** the encoded picture, without sound */
  videoPath: string
  outPath: string
  timeline: TimelineMap | null
  captions: boolean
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

/**
 * Add the soundtrack to a finished picture and write the captions file. The
 * video appears under its final name only once it is complete, so a crash or a
 * full disk never leaves a broken file that looks like a finished one.
 */
export async function finishExport(o: FinishOptions): Promise<{ srtPath: string | null }> {
  const { meta } = o
  const duration = meta.manifest.durationSec
  const { files } = meta.manifest
  const tracks = [
    { file: files.micAudio, gain: meta.project.audio?.mic ?? 1 },
    { file: files.systemAudio, gain: meta.project.audio?.system ?? 1 }
  ].flatMap(({ file, gain }) => (file && existsSync(join(o.recordingDir, file)) ? [{ path: join(o.recordingDir, file), gain }] : []))
  const audio = tracks.map((t) => t.path)
  const partial = `${o.outPath}.partial.mp4`
  const length = (o.timeline ? o.timeline.durationNew : duration).toFixed(3)
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', o.videoPath]
  const tail = ['-c:v', 'copy', '-t', length, '-movflags', '+faststart', partial]
  try {
    if (audio.length === 0) {
      await finished(spawn(o.ffmpeg, [...base, '-map', '0:v', ...tail], { windowsHide: true }), 'saving the video')
    } else {
      // mix all tracks -> cut the silences -> encode next to the finished picture
      const mixer = spawn(
        o.ffmpeg,
        ['-hide_banner', '-loglevel', 'error', ...audio.flatMap((p) => ['-i', p]),
          '-filter_complex', audioMixGraph(audio.length, duration, tracks.map((t) => t.gain)), '-map', '[aout]', '-f', 's16le', 'pipe:1'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      const muxer = spawn(
        o.ffmpeg,
        [...base, '-f', 's16le', '-ar', String(MIX_RATE), '-ac', '2', '-i', 'pipe:0',
          '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '192k', ...tail],
        { windowsHide: true }
      )
      const cutter = new PcmCutter(o.timeline)
      const mixed = finished(mixer, 'mixing the sound')
      const saved = finished(muxer, 'saving the video')
      const feed = pipeline(
        mixer.stdout,
        new Transform({ transform: (chunk: Buffer, _enc, done) => done(null, cutter.push(chunk)) }),
        muxer.stdin
      ).catch((e: NodeJS.ErrnoException) => {
        // the muxer stops reading once the video is complete; anything that
        // really went wrong is reported by the processes themselves
        if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e
      })
      try {
        await Promise.all([saved, feed])
        // killed by the closed pipe when the muxer had enough: not a failure
        await mixed.catch((e: Error) => {
          if (mixer.exitCode !== null && !/pipe/i.test(e.message)) throw e
        })
      } finally {
        mixer.kill()
        muxer.kill()
        await Promise.allSettled([mixed, saved])
      }
    }
    await rename(partial, o.outPath)
  } finally {
    await rm(partial, { force: true })
  }

  if (!o.captions) return { srtPath: null }
  const srt = captionsToSrt(meta.project.captions?.segments ?? [], o.timeline?.toNew)
  if (srt.length === 0) return { srtPath: null }
  const srtPath = o.outPath.replace(/\.mp4$/i, '') + '.srt'
  await writeFile(srtPath, srt, 'utf8')
  return { srtPath }
}
