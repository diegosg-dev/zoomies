/**
 * Captions and repeated sentences with real voices. Ten recordings are put together from read sentences:
 * one is begun, dropped and said again. Which words were said and where the dropped part lies is known.
 *   WHISPER=<whisper-cli> MODEL=<ggml-small-q5_1.bin> SPEECH=<folder> npm run check:speech
 * SPEECH: a folder of LibriSpeech, e.g. https://www.openslr.org/31 (dev-clean-2, CC BY 4.0). Takes about a minute.
 * COUNT=3 fewer recordings, SHOW=1 what was heard, KEEP=<folder> keeps the sound.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyTranscription } from '../src/shared/captions/captions'
import { createWhisperCppTranscriber } from '../src/shared/captions/transcriber'
import { resolveFfmpegPath } from '../src/shared/ffmpeg'
import { defaultProjectFile, type CaptionWord } from '../src/shared/recording/types'

const RATE = 16000
const need = (name: string): string => process.env[name] ?? (console.error(`${name} is missing, see the top of this file`), process.exit(2))
const [cliPath, modelPath, speech] = [need('WHISPER'), need('MODEL'), need('SPEECH')]
const count = Number(process.env.COUNT ?? 10)
const ffmpeg = resolveFfmpegPath()
const work = mkdtempSync(join(tmpdir(), 'zoomies-speech-'))
const ear = createWhisperCppTranscriber({ ffmpeg, cliPath, modelPath, size: 'small' })

const plain = (t: string): string[] => t.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean)
const read = (path: string): Int16Array => {
  const b = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', path, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { maxBuffer: 1e9 })
  return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}
/** loudness of 10 ms at a time */
const levels = (s: Int16Array): number[] => Array.from({ length: Math.floor(s.length / 160) }, (_, i) => Math.sqrt(s.subarray(i * 160, i * 160 + 160).reduce((a, v) => a + v * v, 0) / 160))
/** without the silence at both ends */
const trimmed = (s: Int16Array): Int16Array => {
  const l = levels(s)
  const loud = Math.max(...l) * 0.06
  return s.subarray(l.findIndex((v) => v > loud) * 160, (l.length - [...l].reverse().findIndex((v) => v > loud)) * 160)
}
const wrongWords = (said: string[], heard: string[]): number => {
  let row = heard.map((_, i) => i + 1)
  row.unshift(0)
  said.forEach((w, i) => {
    const next = [i + 1]
    heard.forEach((h, j) => next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + (w === h ? 0 : 1))))
    row = next
  })
  return row.at(-1)!
}

interface Sentence { id: string; path: string; words: string[] }
const speakers = new Map<string, Sentence[]>()
for (const f of readdirSync(speech, { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.trans.txt')).sort()) {
  const folder = join(speech, f, '..')
  for (const line of readFileSync(join(speech, f), 'utf8').trim().split('\n')) {
    const [id, ...words] = line.split(' ')
    if (words.length < 9 || words.length > 22) continue
    const who = id!.split('-')[0]!
    speakers.set(who, [...(speakers.get(who) ?? []), { id: id!, path: join(folder, `${id}.flac`), words: plain(words.join(' ')) }])
  }
}

const main = async (): Promise<void> => {
  const listen = (s: Int16Array, n: number): Promise<CaptionWord[]> => {
    const own = mkdtempSync(join(work, 'one-'))
    const path = join(own, 'in.wav')
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', path], { input: Buffer.from(s.buffer, s.byteOffset, s.byteLength) })
    if (process.env.KEEP) copyFileSync(path, join(process.env.KEEP, `${n}.wav`))
    return ear.transcribe({ audioPath: path, durationSec: s.length / RATE, workDir: own })
  }
  const total = { said: 0, wrong: 0, found: 0, extra: 0, clipped: 0 }
  const late: number[] = []
  const one = async (n: number, who: string, all: Sentence[]): Promise<void> => {
    const [first, two, three] = all as [Sentence, Sentence, Sentence]
    const [a, b, c] = [first, two, three].map((s) => trimmed(read(s.path))) as [Int16Array, Int16Array, Int16Array]
    // begun: about the first 35 to 70 %, broken off where the voice is quietest
    const l = levels(b)
    const about = Math.round(l.length * (0.35 + 0.04 * n))
    let at = about
    for (let i = Math.max(5, about - 25); i < Math.min(l.length - 5, about + 25); i++) if (l[i]! < l[at]!) at = i
    const begun = b.subarray(0, at * 160)
    const gap = (sec: number): Int16Array => new Int16Array(Math.round(sec * RATE)).map((_, i) => ((i * 7919) % 13) - 6)
    const pieces = [gap(0.5), a, gap(0.7), begun, gap(0.25 + 0.08 * n), b, gap(0.7), c, gap(0.5)]
    const starts = pieces.map((_, i) => pieces.slice(0, i).reduce((x, p) => x + p.length, 0) / RATE)
    const sound = new Int16Array(pieces.reduce((x, p) => x + p.length, 0))
    pieces.forEach((p, i) => sound.set(p, Math.round(starts[i]! * RATE)))
    const words = await listen(sound, n)
    const { captions } = applyTranscription(defaultProjectFile(), words, sound.length / RATE)
    const cuts = captions!.repeats ?? []
    const left = words.filter((w) => !cuts.some((r) => w.startSec >= r.start - 1e-6 && w.startSec < r.end - 1e-6))
    // the dropped attempt runs from starts[3] to starts[5]
    const right = cuts.filter((r) => Math.abs(r.start - starts[3]!) < 0.35 && Math.abs(r.end - starts[5]!) < 0.35)
    const extra = cuts.length - right.length
    // more than 50 ms of a sentence that stays is gone
    const clipped = cuts.filter((r) => (r.start < starts[2]! - 0.05) || (r.end > starts[5]! + 0.05)).length
    const said = [...first.words, ...two.words, ...three.words]
    const wrong = wrongWords(said, plain(left.map((w) => w.text).join(' ')))
    for (const i of [1, 7]) {
      const near = words.reduce((x, w) => (Math.abs(w.startSec - starts[i]!) < Math.abs(x - starts[i]!) ? w.startSec : x), Infinity)
      late.push(near - starts[i]!)
    }
    total.said += said.length
    total.wrong += right.length > 0 ? wrong : 0
    total.found += right.length > 0 ? 1 : 0
    total.extra += extra
    total.clipped += clipped
    console.log(`${who.padEnd(5)} dropped ${starts[3]!.toFixed(2)}-${starts[5]!.toFixed(2)}, cut ${cuts.map((r) => `${r.start.toFixed(2)}-${r.end.toFixed(2)}`).join(' ') || 'nothing'}, ${wrong} of ${said.length} words wrong${right.length === 0 || process.env.SHOW ? `\n      heard: ${words.map((w) => w.text).join(' ')}` : ''}`)
  }
  const todo = [...speakers].filter(([, a]) => a.length >= 3).slice(0, count).map(([who, all], n) => () => one(n, who, all))
  // two at a time: the speech program does not use more than four cores well
  await Promise.all([0, 1].map(async () => { for (let next = todo.shift(); next; next = todo.shift()) await next() }))
  const sizes = late.map(Math.abs).sort((x, y) => x - y)
  console.log(`\nrepeats cut: ${total.found} of ${count}, others cut by mistake: ${total.extra}, clipped: ${total.clipped}`)
  console.log(`first words after a pause begin off by ${(sizes[Math.floor(sizes.length / 2)]! * 1000).toFixed(0)} ms (half), ${(sizes.at(-1)! * 1000).toFixed(0)} ms (worst), words inside a sentence are not measured; ${total.wrong} of ${total.said} words wrong where the repeat was cut`)
}
void main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => rmSync(work, { recursive: true, force: true }))
