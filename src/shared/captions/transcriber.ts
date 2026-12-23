import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CaptionWord } from '../recording/types'

const execFileAsync = promisify(execFile)

/**
 * Local transcription goes through this small interface only, the same way
 * Windows capture does. The job rules allow a local speech model such as
 * whisper.cpp to be downloaded ONLY when the user asks — so this machine
 * ships the interface, a deterministic fake for generated recordings, the
 * whisper.cpp backend (untested against a real binary, see PROGRESS.md) and
 * a loud "not configured" stub. No model is downloaded here.
 */
export interface TranscribeRequest {
  audioPath: string
  durationSec: number
  /** recording folder; backends may write temp files next to it */
  workDir: string
}

export interface Transcriber {
  readonly id: string
  transcribe(req: TranscribeRequest): Promise<CaptionWord[]>
}

interface SpeechScriptEntry {
  text: string
  startSec: number
  endSec: number
}

/**
 * Fake transcriber for GENERATED test recordings: reads the scripted speech
 * (speech.json) the generator wrote, exactly where a real engine's words
 * would come from. Real captures never have this file.
 */
export function createSpeechScriptTranscriber(scriptPath: string): Transcriber {
  return {
    id: 'speech-script',
    async transcribe(): Promise<CaptionWord[]> {
      let raw: unknown
      try {
        raw = JSON.parse(await readFile(scriptPath, 'utf8'))
      } catch {
        throw new Error(`no scripted speech found at ${scriptPath}`)
      }
      const entries = Array.isArray(raw) ? (raw as SpeechScriptEntry[]) : []
      const words: CaptionWord[] = []
      for (const e of entries) {
        if (typeof e?.text !== 'string' || e.text.trim().length === 0) continue
        if (typeof e.startSec !== 'number' || typeof e.endSec !== 'number') continue
        words.push({ text: e.text, startSec: e.startSec, endSec: e.endSec })
      }
      if (words.length === 0) throw new Error('scripted speech is empty')
      return words.sort((a, b) => a.startSec - b.startSec)
    }
  }
}

/** Parse a whisper.cpp timestamp string ("HH:MM:SS,mmm") to seconds. */
export function parseWhisperTimestamp(s: string): number {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s)
  if (!m) return NaN
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000
}

interface WhisperEntry {
  text?: unknown
  offsets?: { from?: unknown; to?: unknown }
  timestamps?: { from?: unknown; to?: unknown }
  tokens?: unknown
}

const entryTimes = (e: WhisperEntry): { from: number; to: number } | null => {
  const from = typeof e.offsets?.from === 'number' ? e.offsets.from / 1000 : typeof e.timestamps?.from === 'string' ? parseWhisperTimestamp(e.timestamps.from) : NaN
  const to = typeof e.offsets?.to === 'number' ? e.offsets.to / 1000 : typeof e.timestamps?.to === 'string' ? parseWhisperTimestamp(e.timestamps.to) : NaN
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null
  return { from, to }
}

/**
 * Parse whisper-cli JSON output (`-oj`, with `-wt` word timestamps when the
 * build provides them) into words. Handles two shapes defensively:
 * - entries with a `tokens` array: tokens are accumulated into words (a new
 *   word starts at a token whose text begins with a space) with exact
 *   per-token timings;
 * - plain segment entries: the segment text is split into words and the
 *   segment time is distributed proportionally to word length (approximate).
 * Written against whisper.cpp's documented JSON output; NOT verified against
 * a real binary on this machine (no model downloaded, per job rules).
 */
export function parseWhisperJson(json: unknown, durationSec: number): CaptionWord[] {
  const root = (typeof json === 'object' && json !== null ? json : {}) as { transcription?: unknown }
  const entries = Array.isArray(root.transcription) ? (root.transcription as WhisperEntry[]) : Array.isArray(json) ? (json as WhisperEntry[]) : []
  const words: CaptionWord[] = []
  const push = (text: string, startSec: number, endSec: number): void => {
    const t = text.trim()
    if (t.length === 0) return
    words.push({
      text: t,
      startSec: Math.max(0, Math.min(startSec, durationSec)),
      endSec: Math.max(0, Math.min(Math.max(endSec, startSec + 0.05), durationSec))
    })
  }

  for (const e of entries) {
    const times = entryTimes(e)
    if (!times) continue
    if (Array.isArray(e.tokens) && e.tokens.length > 0) {
      // word-level: accumulate tokens into words
      let curText = ''
      let curStart = times.from
      let curEnd = times.from
      for (const tok of e.tokens as Array<{ text?: unknown; offsets?: { from?: unknown; to?: unknown }; timestamps?: { from?: unknown; to?: unknown } }>) {
        const tt = entryTimes(tok)
        const text = typeof tok.text === 'string' ? tok.text : ''
        if (!tt) continue
        if (text.startsWith(' ') && curText.trim().length > 0) {
          push(curText, curStart, curEnd)
          curText = text
          curStart = tt.from
        } else {
          curText += text
        }
        curEnd = tt.to
      }
      push(curText, curStart, curEnd)
    } else if (typeof e.text === 'string') {
      // segment-level fallback: distribute time by word length
      const parts = e.text.split(/\s+/).filter((p) => p.length > 0)
      const total = parts.reduce((a, p) => a + p.length, 0)
      let acc = times.from
      for (const p of parts) {
        const dur = total > 0 ? ((times.to - times.from) * p.length) / total : 0
        push(p, acc, acc + dur)
        acc += dur
      }
    }
  }
  return words.sort((a, b) => a.startSec - b.startSec)
}

export interface WhisperCppOptions {
  /** path to the whisper-cli binary */
  cliPath: string
  /** path to the local model file (e.g. ggml-small.en.bin) */
  modelPath: string
  language?: string
}

/**
 * Real local transcription through whisper.cpp's cli. Runs fully offline;
 * the binary and model must already exist on the machine (PUNCHIN_WHISPER_CLI
 * / PUNCHIN_WHISPER_MODEL) — they are downloaded only when the user asks.
 */
export function createWhisperCppTranscriber(opts: WhisperCppOptions): Transcriber {
  return {
    id: 'whisper.cpp',
    async transcribe(req: TranscribeRequest): Promise<CaptionWord[]> {
      const outBase = join(req.workDir, '.punchin-transcript')
      try {
        await execFileAsync(
          opts.cliPath,
          [
            '-m', opts.modelPath,
            '-f', req.audioPath,
            '-oj', '-wt',
            '-of', outBase,
            ...(opts.language ? ['-l', opts.language] : [])
          ],
          { maxBuffer: 64 * 1024 * 1024 }
        )
        const json = JSON.parse(await readFile(`${outBase}.json`, 'utf8')) as unknown
        const words = parseWhisperJson(json, req.durationSec)
        if (words.length === 0) throw new Error('whisper.cpp produced no words')
        return words
      } finally {
        // temp transcript files must not linger in the recording folder
        for (const ext of ['.json', '.txt']) {
          await rm(`${outBase}${ext}`, { force: true }).catch(() => undefined)
        }
      }
    }
  }
}

/** Stub used when no transcription backend is configured: fails loudly. */
export function createUnavailableTranscriber(message: string): Transcriber {
  return {
    id: 'unavailable',
    async transcribe(): Promise<CaptionWord[]> {
      throw new Error(message)
    }
  }
}

export const WHISPER_NOT_CONFIGURED_MESSAGE =
  'Caption transcription needs a local speech model (whisper.cpp). ' +
  'None is configured on this machine — the model is downloaded only when you ask for it. ' +
  'Set PUNCHIN_WHISPER_CLI and PUNCHIN_WHISPER_MODEL to enable it. See TRY-ON-WINDOWS.md.'
