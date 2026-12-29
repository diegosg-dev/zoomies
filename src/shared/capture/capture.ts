import { rm } from 'node:fs/promises'
import type { MotionSettings, Rect, RecordingManifest, SceneView, ScreenSize } from '../recording/types'
import { defaultProjectFile } from '../recording/types'
import type { EventsFile } from '../recording/types'
import { generateTestRecording } from '../generator/generate'
import { RECORDING_FILES, readRecordingMeta, writeRecordingMeta } from '../recording/io'
import type { RecordingMeta } from '../recording/io'

export interface CaptureSource {
  id: string
  kind: 'screen' | 'window'
  name: string
  rect?: Rect
  /** small picture of the source, as a data URL */
  thumbnail?: string
  /** icon of the program, as a data URL */
  icon?: string
}

export interface CaptureSettings {
  source: CaptureSource
  mic: boolean
  systemAudio: boolean
  webcam: boolean
  /** chosen devices; absent = system default */
  micId?: string
  webcamId?: string
  /** webcam label from the main window, so the live view picks the same camera in its own session */
  webcamLabel?: string
  /** false: only zooms the user makes (default true) */
  autoZoom?: boolean
  /** the view changes by itself between face and screen (default true) */
  autoViews?: boolean
  /** how the camera of the finished video moves */
  motion?: MotionSettings
  outDir: string
  durationSec?: number
  seed?: number
}

/**
 * Recording goes through this small interface only. `start` must leave a
 * recoverable partial folder behind (manifest with status 'recording') so a
 * crash never loses the recording; `stop` finalizes it as 'complete'. The real
 * implementation is src/main/capture; the fake below serves the tests.
 */
export interface Recorder {
  start(settings: CaptureSettings): Promise<void>
  /** Note on disk where the video begins and what is left out, so that recovering after a crash knows it too. */
  mark(marks: CaptureMarks): Promise<void>
  stop(endAtMs?: number): Promise<RecordingMeta>
  /** Stop and delete everything that was recorded. */
  discard(): Promise<void>
}

/** Moments of a running recording, wall clock (ms since 1970). */
export interface CaptureMarks {
  /** the countdown was over */
  beginAtMs?: number
  /** the user paused; the last one may still be open */
  pauses?: Array<{ fromMs: number; toMs?: number }>
  /** zooms the user made while recording; the last one may still be open */
  zooms?: MarkedZoom[]
  /** false: only those, no automatic ones */
  autoZoom?: boolean
  /** the user took over then: automatic zooms only before that */
  autoUntilMs?: number
  motion?: MotionSettings
  /** the view changes by itself wherever none was chosen */
  autoViews?: boolean
  /** the user chose a view, which counts until the next one; null = Zoomies decides again */
  views?: Array<{ atMs: number; view: SceneView | null }>
  /** what the user began to talk about, from their list of topics */
  topics?: Array<{ atMs: number; title: string }>
  /** the user pressed the mistake key: what was said last will be said again */
  mistakes?: number[]
}

export interface MarkedZoom {
  fromMs: number
  toMs?: number
  /** place as a part (0..1) of the width and height of the picture */
  x: number
  y: number
  still?: boolean
  /** how close; absent = as close as an automatic zoom */
  scale?: number
}

export interface CaptureBackend {
  /** `pictures`: with a small picture and an icon of each, which takes much longer */
  listSources(pictures?: boolean): Promise<CaptureSource[]>
  createRecorder(): Recorder
}

const screenOf = (s: CaptureSettings): ScreenSize =>
  s.source.rect ? { width: s.source.rect.w, height: s.source.rect.h } : { width: 1920, height: 1080 }

/** Fake backend for tests: produces generated recordings. The app never uses it. */
export function createFakeRecorder(defaultSeed = 7): Recorder {
  let settings: CaptureSettings | null = null
  return {
    async start(s) {
      settings = s
      const screen = screenOf(s)
      const manifest: RecordingManifest = {
        version: 1,
        app: 'zoomies',
        createdAt: new Date().toISOString(),
        durationSec: 0,
        status: 'recording',
        screen: { ...screen, scaleFactor: 1 },
        files: {
          video: RECORDING_FILES.video,
          micAudio: s.mic ? RECORDING_FILES.micAudio : null,
          systemAudio: s.systemAudio ? RECORDING_FILES.systemAudio : null,
          webcam: s.webcam ? RECORDING_FILES.webcam : null,
          events: RECORDING_FILES.events
        }
      }
      const events: EventsFile = { version: 1, clock: 'seconds-since-record-start', events: [] }
      await writeRecordingMeta(s.outDir, { manifest, events, project: defaultProjectFile() })
    },
    async mark() {},
    async discard() {
      if (settings) await rm(settings.outDir, { recursive: true, force: true })
      settings = null
    },
    async stop() {
      if (!settings) throw new Error('recorder was not started')
      const s = settings
      settings = null
      await generateTestRecording({
        outDir: s.outDir,
        screen: screenOf(s),
        durationSec: s.durationSec ?? 12,
        seed: s.seed ?? defaultSeed,
        webcam: s.webcam,
        mic: s.mic,
        systemAudio: s.systemAudio
      })
      return readRecordingMeta(s.outDir)
    }
  }
}

export function createFakeBackend(seed = 7): CaptureBackend {
  return {
    async listSources() {
      return [
        { id: 'fake:screen', kind: 'screen', name: 'Entire screen (fake)' },
        { id: 'fake:window', kind: 'window', name: 'editor - demo.ts (fake)', rect: { x: 0, y: 0, w: 1280, h: 720 } }
      ]
    },
    createRecorder: () => createFakeRecorder(seed)
  }
}
