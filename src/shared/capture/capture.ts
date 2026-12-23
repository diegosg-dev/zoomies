import type { Rect, RecordingManifest, ScreenSize } from '../recording/types'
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
}

export interface CaptureSettings {
  source: CaptureSource
  mic: boolean
  systemAudio: boolean
  webcam: boolean
  outDir: string
  durationSec?: number
  seed?: number
}

/**
 * Windows capture goes through this small interface only. `start` must leave a
 * recoverable partial folder behind (manifest with status 'recording') so a
 * crash never loses the recording; `stop` finalizes it as 'complete'.
 * The real Windows backend is not implemented yet — see TRY-ON-WINDOWS.md.
 */
export interface Recorder {
  start(settings: CaptureSettings): Promise<void>
  stop(): Promise<RecordingMeta>
}

export interface CaptureBackend {
  listSources(): Promise<CaptureSource[]>
  createRecorder(): Recorder
}

const screenOf = (s: CaptureSettings): ScreenSize =>
  s.source.rect ? { width: s.source.rect.w, height: s.source.rect.h } : { width: 1920, height: 1080 }

/** Fake backend: produces generated test recordings. Used on this headless dev machine and in tests. */
export function createFakeRecorder(defaultSeed = 7): Recorder {
  let settings: CaptureSettings | null = null
  return {
    async start(s) {
      settings = s
      const screen = screenOf(s)
      const manifest: RecordingManifest = {
        version: 1,
        app: 'punchin',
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
