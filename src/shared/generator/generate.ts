import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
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
  mic?: boolean
  systemAudio?: boolean
  /** write scripted speech (speech.json) for the fake transcriber; default: same as mic */
  speech?: boolean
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
  const mic = opts.mic ?? true
  const systemAudio = opts.systemAudio ?? true
  const speech = opts.speech ?? mic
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
    status: 'complete',
    screen: { width: screen.width, height: screen.height, scaleFactor: 1 },
    files: {
      video: RECORDING_FILES.video,
      micAudio: mic ? RECORDING_FILES.micAudio : null,
      systemAudio: systemAudio ? RECORDING_FILES.systemAudio : null,
      webcam: webcam ? RECORDING_FILES.webcam : null,
      events: RECORDING_FILES.events,
      ...(speech ? { speechScript: RECORDING_FILES.speechScript } : {})
    }
  }
  await writeRecordingMeta(opts.outDir, { manifest, events, project: defaultProjectFile() })
  if (speech) {
    await writeFile(join(opts.outDir, RECORDING_FILES.speechScript), JSON.stringify(scene.speech, null, 2) + '\n', 'utf8')
  }

  if (runFfmpeg) {
    const ffmpeg = opts.ffmpegPath ?? resolveFfmpegPath()
    await execFileAsync(
      ffmpeg,
      ffmpegArgs({ outDir: opts.outDir, screen, durationSec, fps, webcam, mic, systemAudio, windows: scene.windows }),
      { maxBuffer: 16 * 1024 * 1024 }
    )
  }
  return { manifest, events }
}

export interface FfmpegSceneConfig {
  outDir: string
  screen: ScreenSize
  durationSec: number
  fps: number
  webcam: boolean
  mic: boolean
  systemAudio: boolean
  windows: ScriptedWindow[]
}

export function ffmpegArgs(cfg: FfmpegSceneConfig): string[] {
  const W = cfg.screen.width
  const H = cfg.screen.height
  const args = ['-y', '-hide_banner', '-loglevel', 'error']

  // sources: fake screen content, optional mic tone, system tone, webcam
  const sources: Array<{ kind: 'video' | 'mic' | 'sys' | 'cam'; spec: string }> = [
    { kind: 'video', spec: `testsrc2=size=${W}x${H}:rate=${cfg.fps}:duration=${cfg.durationSec}` },
    ...(cfg.mic ? [{ kind: 'mic' as const, spec: `sine=frequency=523.25:sample_rate=44100:duration=${cfg.durationSec}` }] : []),
    ...(cfg.systemAudio
      ? [{ kind: 'sys' as const, spec: `sine=frequency=196:sample_rate=44100:duration=${cfg.durationSec}` }]
      : []),
    ...(cfg.webcam ? [{ kind: 'cam' as const, spec: `testsrc2=size=320x240:rate=${cfg.fps}:duration=${cfg.durationSec}` }] : [])
  ]
  for (const s of sources) args.push('-f', 'lavfi', '-i', s.spec)
  const idx = (kind: 'video' | 'mic' | 'sys' | 'cam'): number => sources.findIndex((s) => s.kind === kind)

  const boxes = cfg.windows
    .map(
      (w) =>
        `drawbox=x=${w.bounds.x}:y=${w.bounds.y}:w=${w.bounds.w}:h=${w.bounds.h}:color=${w.color}@0.85:t=fill:enable='between(t,${w.showFrom},${w.showTo})'`
    )
    .join(',')
  const videoChain = boxes ? `${boxes},format=yuv420p` : 'format=yuv420p'
  const filterParts = [`[${idx('video')}:v]${videoChain}[vid]`]
  if (cfg.mic) filterParts.push(`[${idx('mic')}:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=mono[mic]`)
  if (cfg.systemAudio)
    filterParts.push(`[${idx('sys')}:a]aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=mono[sys]`)
  if (cfg.webcam) filterParts.push(`[${idx('cam')}:v]format=yuv420p[cam]`)
  args.push('-filter_complex', filterParts.join(';'))

  // raw video carries no audio and no cursor: audio lives in separate files
  args.push(
    '-map', '[vid]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
    join(cfg.outDir, RECORDING_FILES.video)
  )
  if (cfg.mic) args.push('-map', '[mic]', '-c:a', 'pcm_s16le', join(cfg.outDir, RECORDING_FILES.micAudio))
  if (cfg.systemAudio)
    args.push('-map', '[sys]', '-c:a', 'pcm_s16le', join(cfg.outDir, RECORDING_FILES.systemAudio))
  if (cfg.webcam) {
    args.push(
      '-map', '[cam]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
      join(cfg.outDir, RECORDING_FILES.webcam)
    )
  }
  return args
}
