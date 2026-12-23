import type { Rect } from '../recording/types'
import { generateTestRecording } from '../generator/generate'
import { readRecordingMeta } from '../recording/io'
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
 * Windows capture goes through this small interface only. The real
 * implementation is Windows-only (see TRY-ON-WINDOWS.md); the fake one
 * produces a generated test recording and is what tests use.
 */
export interface Recorder {
  start(settings: CaptureSettings): Promise<void>
  stop(): Promise<RecordingMeta>
}

export function createFakeRecorder(defaultSeed = 7): Recorder {
  let settings: CaptureSettings | null = null
  return {
    async start(s) {
      settings = s
    },
    async stop() {
      if (!settings) throw new Error('recorder was not started')
      const screen = settings.source.rect
        ? { width: settings.source.rect.w, height: settings.source.rect.h }
        : { width: 1920, height: 1080 }
      await generateTestRecording({
        outDir: settings.outDir,
        screen,
        durationSec: settings.durationSec ?? 12,
        seed: settings.seed ?? defaultSeed,
        webcam: settings.webcam
      })
      return readRecordingMeta(settings.outDir)
    }
  }
}
