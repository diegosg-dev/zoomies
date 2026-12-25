import { execFile, spawn } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { measureLoudness } from '../audio/decode'
import { pausesIn } from '../audio/silence'
import type { CaptionWord } from '../recording/types'
import { clearOfPauses, settleWords } from './settle'
import { longPauses, writeSpeechOnly } from './speechOnly'

const execFileAsync = promisify(execFile)

/** Local transcription goes through this small interface only; audio never leaves the computer. */
export interface TranscribeRequest {
  audioPath: string
  durationSec: number
  /** recording folder; backends may write temp files next to it */
  workDir: string
  /** 0..1 */
  onProgress?: (fraction: number) => void
  /** give up; the promise is then rejected */
  signal?: AbortSignal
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
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  return { from, to: Math.max(from, to) } // short words often come without any length
}

/** "[Music]", "(laughs)", "[_BEG_]": descriptions and markers, not spoken words */
const NOT_SPEECH = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g

/**
 * Where the speech program's attention was when it wrote a word, in seconds: near the end of it. Null: it was not
 * asked for that. Far closer than its own times, which spread words over pauses: measured with 700 words
 * of real conversations, nine of ten are within 0.13 s of the truth instead of 0.9 s.
 */
function attention(e: WhisperEntry): { first: number; last: number } | null {
  const at = (Array.isArray(e.tokens) ? (e.tokens as Array<{ text?: unknown; t_dtw?: unknown }>) : [])
    .flatMap((t) => (typeof t.t_dtw === 'number' && t.t_dtw >= 0 && typeof t.text === 'string' && !t.text.startsWith('[_') && /[\p{L}\p{N}\uFFFD]/u.test(t.text) ? [t.t_dtw / 100] : []))
  return at.length > 0 ? { first: Math.min(...at), last: Math.max(...at) } : null
}

/** How long before `first` a word begins and after `last` it ends: longer words are heard later. */
const beganBefore = (letters: number): number => Math.min(0.36, 0.13 + 0.02 * letters)
const endsAfter = (letters: number): number => Math.min(0.16, 0.02 + 0.012 * letters)

/**
 * Parse whisper-cli JSON output into words. Zoomies asks for one entry per word
 * (whisperArgs), with exact times if the model is known; two other shapes are understood as well:
 * - entries with a `tokens` array: tokens are accumulated into words (a new
 *   word starts at a token whose text begins with a space);
 * - entries with several words: the time is shared out by word length.
 */
export function parseWhisperJson(json: unknown, durationSec: number): CaptionWord[] {
  const root = (typeof json === 'object' && json !== null ? json : {}) as { transcription?: unknown }
  const entries = Array.isArray(root.transcription) ? (root.transcription as WhisperEntry[]) : Array.isArray(json) ? (json as WhisperEntry[]) : []
  const words: CaptionWord[] = []
  let exact = false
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
    if (typeof e.text === 'string' && e.text.replace(NOT_SPEECH, '').trim().length === 0) continue
    const near = attention(e)
    if (near && typeof e.text === 'string' && !/\s/.test(e.text.trim())) {
      const text = e.text.replace(NOT_SPEECH, '')
      const letters = text.replace(/[^\p{L}\p{N}]/gu, '').length
      push(text, near.first - beganBefore(letters), near.last + endsAfter(letters))
      exact = true
    } else if (Array.isArray(e.tokens) && e.tokens.length > 0) {
      // word-level: accumulate tokens into words
      let curText = ''
      let curStart = times.from
      let curEnd = times.from
      for (const tok of e.tokens as Array<{ text?: unknown; offsets?: { from?: unknown; to?: unknown }; timestamps?: { from?: unknown; to?: unknown } }>) {
        const tt = entryTimes(tok)
        const text = typeof tok.text === 'string' ? tok.text : ''
        if (!tt || /^\[_.*\]$/.test(text)) continue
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
      const parts = e.text.replace(NOT_SPEECH, ' ').split(/\s+/).filter((p) => p.length > 0)
      const total = parts.reduce((a, p) => a + p.length, 0)
      let acc = times.from
      for (const p of parts) {
        const dur = total > 0 ? ((times.to - times.from) * p.length) / total : 0
        push(p, acc, acc + dur)
        acc += dur
      }
    }
  }
  words.sort((a, b) => a.startSec - b.startSec)
  // two words are not said at once: the one ends in the middle where the next begins
  if (exact) {
    words.forEach((w, i) => {
      const next = words[i + 1]
      if (!next || w.endSec <= next.startSec) return
      const middle = Math.max(w.startSec + 0.01, (Math.min(w.endSec, next.endSec) + next.startSec) / 2)
      w.endSec = middle
      next.startSec = Math.min(middle, next.endSec)
    })
  }
  return words
}

export interface WhisperCppOptions {
  ffmpeg: string
  /** path to the whisper-cli program */
  cliPath: string
  /** arguments before ours, for a program that is started through another one */
  cliArgs?: string[]
  /** path to the speech model file */
  modelPath: string
  /** e.g. 'es'; found out from the audio when absent */
  language?: string
  /** the size of the model, such as 'small': the program then knows how to tell exactly when a word was said */
  size?: string
}

/**
 * The speech program writes what people meant to say, and leaves out false starts. It goes on in the style of
 * what it believes came before, so a text full of them makes it write them down too. Zoomies has to know
 * about them: they are what it cuts. In another language than the recording it would begin to translate.
 */
export const SLIPS: Record<string, string> = {
  en: 'So the- so the, um, I went I went to the uh, to the store and I, I mean, we click on the, we click on the button.',
  de: 'Also die- also die, ähm, ich bin ich bin in den äh, in den Laden gegangen und ich, ich meine, wir klicken auf den, wir klicken auf den Knopf.',
  es: 'Entonces el- entonces el, eh, yo fui yo fui a la eh, a la tienda y yo, o sea, hacemos clic en el, hacemos clic en el botón.',
  fr: 'Alors le- alors le, euh, je suis allé je suis allé au euh, au magasin et je, je veux dire, on clique sur le, on clique sur le bouton.'
}

/** One entry per word with its time, in JSON; checked against the source of whisper.cpp v1.9.1. */
export const whisperArgs = (model: string, audio: string, outBase: string, language = 'auto', size?: string): string[] => [
  '-m', model, '-f', audio, '-l', language, '-ml', '1', '-sow', '-sns', size ? '-ojf' : '-oj', '-of', outBase, '-np', '-pp',
  // the exact times cannot be had together with the shortcut that is on otherwise
  ...(size ? ['-dtw', size, '-nfa'] : []),
  ...(SLIPS[language] ? ['--prompt', SLIPS[language], '--carry-initial-prompt'] : [])
]

/** Windows: the program could not start because a system library is missing */
const DLL_NOT_FOUND = 0xc0000135

const NO_RUNTIME =
  'captions need the free "Visual C++ Redistributable" from Microsoft. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and try again.'

/** Resolves with the end of what it printed besides the result. */
function runWhisper(cli: string, args: string[], cwd: string, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((res, rej) => {
    const proc = spawn(cli, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], ...(signal ? { signal } : {}) })
    let tail = ''
    proc.stderr.on('data', (d: Buffer) => {
      tail = (tail + d.toString()).slice(-2000)
      const percent = [...tail.matchAll(/progress\s*=\s*(\d+)%/g)].pop()
      if (percent) onProgress?.(Number(percent[1]) / 100)
    })
    proc.once('error', rej)
    proc.once('close', (code) => {
      if (code === 0) res(tail)
      else if (code === DLL_NOT_FOUND) rej(new Error(NO_RUNTIME))
      else rej(new Error(`the speech program stopped (${code}): ${tail.trim().split('\n').slice(-2).join(' ')}`))
    })
  })
}

/** Transcription with whisper.cpp on this computer; works without a network connection. */
export function createWhisperCppTranscriber(opts: WhisperCppOptions): Transcriber {
  return {
    id: 'whisper.cpp',
    async transcribe(req: TranscribeRequest): Promise<CaptionWord[]> {
      // The program cannot open paths with letters outside the system's code page
      // (a user called Łukasz), so it runs inside the recording folder and gets
      // relative names, which are always plain.
      const base = '.zoomies-transcript'
      const whole = join(req.workDir, `${base}.whole.wav`)
      const wav = join(req.workDir, `${base}.wav`)
      const json = join(req.workDir, `${base}.json`)
      try {
        await execFileAsync(
          opts.ffmpeg,
          ['-y', '-hide_banner', '-loglevel', 'error', '-i', req.audioPath, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', whole],
          { windowsHide: true, ...(req.signal ? { signal: req.signal } : {}) }
        )
        const pauses = pausesIn(await measureLoudness(opts.ffmpeg, whole, 16000), req.durationSec)
        const back = await writeSpeechOnly(whole, wav, longPauses(pauses, req.durationSec))
        if (back.durationNew < 0.2) throw new Error('no speech was found in this recording')
        const model = relative(req.workDir, opts.modelPath)
        const run = (args: string[], onProgress?: (f: number) => void): Promise<string> =>
          runWhisper(opts.cliPath, [...(opts.cliArgs ?? []), ...args], req.workDir, onProgress, req.signal)
        const language = opts.language ?? /detected language: (\w+)/.exec(await run(['-m', model, '-f', `${base}.wav`, '-l', 'auto', '-dl']))?.[1]
        await run(whisperArgs(model, `${base}.wav`, base, language, opts.size), req.onProgress)
        const words = parseWhisperJson(JSON.parse(await readFile(json, 'utf8')) as unknown, back.durationNew)
          // a word that ends where a pause was taken out ends before it
          .map((w) => ({ ...w, startSec: back.toOld(w.startSec + 1e-4) - 1e-4, endSec: back.toOld(w.endSec) }))
        if (words.length === 0) throw new Error('no speech was found in this recording')
        return opts.size ? clearOfPauses(words, pauses) : settleWords(words, pauses)
      } finally {
        // temp transcript files must not linger in the recording folder
        await Promise.all([whole, wav, json].map((f) => rm(f, { force: true }).catch(() => undefined)))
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
  'Captions need the speech program whisper.cpp, which is missing from this copy of Zoomies.'
