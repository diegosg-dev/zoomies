import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { applyTranscription } from '../shared/captions/captions'
import { downloadModel, SPEECH_MODEL } from '../shared/captions/speechModel'
import {
  createSpeechScriptTranscriber,
  createUnavailableTranscriber,
  createWhisperCppTranscriber,
  WHISPER_NOT_CONFIGURED_MESSAGE,
  type Transcriber
} from '../shared/captions/transcriber'
import type { CaptionProgress } from '../shared/ipc'
import type { RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import type { ProjectFile } from '../shared/recording/types'

const programPath = (): string =>
  process.env.ZOOMIES_WHISPER_CLI ?? join(process.resourcesPath, 'whisper', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli')
const modelPath = (): string => process.env.ZOOMIES_WHISPER_MODEL ?? join(app.getPath('userData'), 'models', SPEECH_MODEL.file)

/** Bytes that making captions will download first; 0 when everything is in place. */
export const captionsDownloadBytes = (): number => (existsSync(programPath()) && !existsSync(modelPath()) ? SPEECH_MODEL.bytes : 0)

async function pickTranscriber(
  ffmpeg: string,
  dir: string,
  meta: RecordingMeta,
  onProgress: (p: CaptionProgress) => void,
  signal?: AbortSignal,
  spoken: string | null = null
): Promise<Transcriber> {
  // generated test recordings bring their words along; real ones never have this file
  const script = meta.manifest.files.speechScript
  if (script && existsSync(join(dir, script))) return createSpeechScriptTranscriber(join(dir, script))
  if (!existsSync(programPath())) return createUnavailableTranscriber(WHISPER_NOT_CONFIGURED_MESSAGE)
  await downloadModel(SPEECH_MODEL, modelPath(), (fraction) => onProgress({ step: 'download', fraction }), signal)
  const language = process.env.ZOOMIES_WHISPER_LANG ?? spoken
  return createWhisperCppTranscriber({ ffmpeg, cliPath: programPath(), modelPath: modelPath(), ...(process.env.ZOOMIES_WHISPER_MODEL ? {} : { size: SPEECH_MODEL.size }), ...(language ? { language } : {}) })
}

/** Turn what was said into captions. Happens on this computer; only the model may have to be fetched once. */
export async function makeCaptions(
  ffmpeg: string,
  dir: string,
  meta: RecordingMeta,
  onProgress: (p: CaptionProgress) => void,
  signal?: AbortSignal,
  /** such as 'en'; null = find out from the sound */
  language: string | null = null
): Promise<ProjectFile> {
  const { files, durationSec } = meta.manifest
  const audio = files.micAudio ?? files.systemAudio
  if (!audio) throw new Error('this recording has no sound')
  const audioPath = join(dir, audio)
  if (!existsSync(audioPath)) throw new Error('the sound file is missing from the recording folder')
  const transcriber = await pickTranscriber(ffmpeg, dir, meta, onProgress, signal, language)
  onProgress({ step: 'listen', fraction: 0 })
  const words = await transcriber.transcribe({
    audioPath, durationSec, workDir: dir, onProgress: (fraction) => onProgress({ step: 'listen', fraction }), ...(signal ? { signal } : {})
  })
  return sanitizeProject(applyTranscription(meta.project, words, durationSec))
}
