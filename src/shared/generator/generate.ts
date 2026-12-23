import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { validateEvents } from '../recording/events'
import { RECORDING_FILES, writeRecordingMeta } from '../recording/io'
import { defaultProjectFile } from '../recording/types'
import type { EventsFile, RecordingManifest, ScreenSize } from '../recording/types'
import { resolveFfmpegPath } from '../ffmpeg'
import { scriptScene } from './scene'
import type { ScriptedWindow } from './scene'

const execFileAsync = promisify(execFile)

export interface GenerateOptions {
  outDir: string
  screen?: ScreenSize
  durationSec?: number
  fps?: number
  seed?: number
  webcam?: boolean
  ffmpegPath?: string
  /** false writes only the metadata files (fast tests of the pure parts) */
  runFfmpeg?: boolean
}

export interface GeneratedRecording {
  manifest: RecordingManifest
  events: EventsFile
}

/**
 * Generate a made-up recording (video + separate audio + scripted events) into
 * a recording folder, exactly in the on-disk format a real capture produces.
 * This machine has no screen, so all testing uses these.
 */
export async function generateTestRecording(opts: GenerateOptions): Promise<GeneratedRecording> {
  const screen = opts.screen ?? { width: 1920, height: 1080 }
  const durationSec = opts.durationSec ?? 12
  const fps = opts.fps ?? 30
  const seed = opts.seed ?? 1
  const webcam = opts.webcam ?? true
  const runFfmpeg = opts.runFfmpeg ?? true

  const scene = scriptScene({ screen, durationSec, seed })
  const errors = validateEvents(scene.events, durationSec)
  if (errors.length > 0) throw new Error(`generated events failed validation: ${errors.join('; ')}`)

  const events: EventsFile = { version: 1, clock: 'seconds-since-record-start', events: scene.events }
  const manifest: RecordingManifest = {
    version: 1,
    app: 'punchin',
    createdAt: new Date().toISOString(),
    durationSec,
    screen: { width: screen.width, height: screen.height, scaleFactor: 1 },
    files: {
      video: RECORDING_FILES.video,
      micAudio: RECORDING_FILES.micAudio,
      systemAudio: RECORDING_FILES.systemAudio,
      webcam: webcam ? RECORDING_FILES.webcam : null,
      events: RECORDING_FILES.events
    }
  }
  await writeRecordingMeta(opts.outDir, { manifest, events, project: defaultProjectFile() })

  if (runFfmpeg) {
    const ffmpeg = opts.ffmpegPath ?? resolveFfmpegPath()
    await execFileAsync(ffmpeg, ffmpegArgs(opts.outDir, screen, durationSec, fps, webcam, scene.windows), {
      maxBuffer: 16 * 1024 * 1024
    })
  }
  return { manifest, events }
}

export function ffmpegArgs(
  outDir: string,
  screen: ScreenSize,
  durationSec: number,
  fps: number,
  webcam: boolean,
  windows: ScriptedWindow[]
): string[] {
  const W = screen.width
  const H = screen.height
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  // sources: fake screen content, mic tone, system tone, optional webcam
  args.push('-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=${fps}:duration=${durationSec}`)
  args.push('-f', 'lavfi', '-i', `sine=frequency=523.25:sample_rate=44100:duration=${durationSec}`)
  args.push('-f', 'lavfi', '-i', `sine=frequency=196:sample_rate=44100:duration=${durationSec}`)
  if (webcam) args.push('-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=${fps}:duration=${durationSec}`)

  const boxes = windows
    .map(
      (w) =>
        `drawbox=x=${w.bounds.x}:y=${w.bounds.y}:w=${w.bounds.w}:h=${w.bounds.h}:color=${w.color}@0.85:t=fill:enable='between(t,${w.showFrom},${w.showTo})'`
    )
    .join(',')
  const videoChain = boxes ? `${boxes},format=yuv420p` : 'format=yuv420p'
  const filter = [
    `[0:v]${videoChain}[vid]`,
    '[1:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=mono[mic]',
    '[2:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=mono[sys]',
    ...(webcam ? ['[3:v]format=yuv420p[cam]'] : [])
  ].join(';')
  args.push('-filter_complex', filter)

  // raw video carries no audio and no cursor: audio lives in separate files
  args.push('-map', '[vid]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', join(outDir, RECORDING_FILES.video))
  args.push('-map', '[mic]', '-c:a', 'pcm_s16le', join(outDir, RECORDING_FILES.micAudio))
  args.push('-map', '[sys]', '-c:a', 'pcm_s16le', join(outDir, RECORDING_FILES.systemAudio))
  if (webcam) {
    args.push('-map', '[cam]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', join(outDir, RECORDING_FILES.webcam))
  }
  return args
}
