import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveFfmpegPath } from '../ffmpeg'
import {
  createSpeechScriptTranscriber,
  createUnavailableTranscriber,
  createWhisperCppTranscriber,
  parseWhisperJson,
  parseWhisperTimestamp,
  whisperArgs,
  WHISPER_NOT_CONFIGURED_MESSAGE
} from './transcriber'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('createSpeechScriptTranscriber (fake, generated recordings)', () => {
  it('reads scripted words from speech.json, sorted by time', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-transcriber-test-'))
    const scriptPath = join(dir, 'speech.json')
    await writeFile(
      scriptPath,
      JSON.stringify([
        { text: 'world', startSec: 1.4, endSec: 1.8 },
        { text: 'hello', startSec: 1.0, endSec: 1.3 },
        { junk: true },
        { text: '', startSec: 2, endSec: 3 }
      ]),
      'utf8'
    )
    const t = createSpeechScriptTranscriber(scriptPath)
    const words = await t.transcribe({ audioPath: join(dir, 'mic.wav'), durationSec: 10, workDir: dir })
    expect(words).toEqual([
      { text: 'hello', startSec: 1.0, endSec: 1.3 },
      { text: 'world', startSec: 1.4, endSec: 1.8 }
    ])
  })

  it('fails loudly when the script is missing or empty', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zoomies-transcriber-test-'))
    const missing = createSpeechScriptTranscriber(join(dir, 'nope.json'))
    await expect(missing.transcribe({ audioPath: 'x', durationSec: 1, workDir: dir })).rejects.toThrow(/no scripted speech/)
    const emptyPath = join(dir, 'speech.json')
    await writeFile(emptyPath, '[]', 'utf8')
    const empty = createSpeechScriptTranscriber(emptyPath)
    await expect(empty.transcribe({ audioPath: 'x', durationSec: 1, workDir: dir })).rejects.toThrow(/empty/)
  })
})

describe('parseWhisperTimestamp', () => {
  it('parses HH:MM:SS,mmm', () => {
    expect(parseWhisperTimestamp('00:00:01,500')).toBeCloseTo(1.5, 6)
    expect(parseWhisperTimestamp('01:02:03,250')).toBeCloseTo(3723.25, 6)
    expect(Number.isNaN(parseWhisperTimestamp('garbage'))).toBe(true)
  })
})

describe('parseWhisperJson', () => {
  it('builds words from token-level timestamps (whisper -wt shape)', () => {
    const json = {
      transcription: [
        {
          offsets: { from: 0, to: 2000 },
          timestamps: { from: '00:00:00,000', to: '00:00:02,000' },
          text: ' Hello world',
          tokens: [
            { text: ' Hello', offsets: { from: 0, to: 900 } },
            { text: ' world', offsets: { from: 900, to: 2000 } }
          ]
        }
      ]
    }
    const words = parseWhisperJson(json, 10)
    expect(words).toEqual([
      { text: 'Hello', startSec: 0, endSec: 0.9 },
      { text: 'world', startSec: 0.9, endSec: 2 }
    ])
  })

  it('falls back to proportional word split for segment-level entries', () => {
    const json = {
      transcription: [
        { offsets: { from: 1000, to: 3000 }, text: 'aa bbb' }
      ]
    }
    const words = parseWhisperJson(json, 10)
    expect(words).toHaveLength(2)
    expect(words[0]!.text).toBe('aa')
    expect(words[1]!.text).toBe('bbb')
    // 2/5 of the 2 s segment for 'aa', 3/5 for 'bbb'
    expect(words[0]!.startSec).toBeCloseTo(1, 6)
    expect(words[0]!.endSec).toBeCloseTo(1.8, 6)
    expect(words[1]!.endSec).toBeCloseTo(3, 6)
  })

  it('parses timestamp strings when offsets are absent and clamps to the duration', () => {
    const json = {
      transcription: [{ timestamps: { from: '00:00:08,000', to: '00:00:12,000' }, text: 'late words' }]
    }
    const words = parseWhisperJson(json, 10)
    expect(words[0]!.startSec).toBeCloseTo(8, 6)
    expect(words[1]!.endSec).toBeLessThanOrEqual(10)
  })

  it('keeps words without length and leaves out what was not spoken', () => {
    const entry = (text: string, from: number, to: number) => ({ text, offsets: { from, to } })
    const json = {
      transcription: [entry(' [Music]', 0, 900), entry(' ¿Qué', 1000, 1200), entry(' es', 1200, 1200), entry(' esto?', 1200, 1700), entry('', 1700, 1800)]
    }
    const words = parseWhisperJson(json, 10)
    expect(words.map((w) => w.text)).toEqual(['¿Qué', 'es', 'esto?'])
    expect(words[1]!.endSec).toBeGreaterThan(words[1]!.startSec)
  })

  it('takes the exact times where the program gives them, and lets no two words overlap', () => {
    const entry = (text: string, from: number, to: number, ...at: number[]) => ({
      text, offsets: { from, to }, tokens: [{ text: '[_BEG_]', t_dtw: -1 }, ...at.map((t_dtw, i) => ({ text: i === 0 ? text : 'x', offsets: { from, to }, t_dtw })), { text: ',', t_dtw: 990 }]
    })
    // its own times spread the words over the pause before them
    const words = parseWhisperJson({ transcription: [entry(' we', 0, 1500, 220), entry(' click', 1500, 2600, 250), entry(' subtitles,', 2600, 3000, 330, 360)] }, 10)
    expect(words.map((w) => w.text)).toEqual(['we', 'click', 'subtitles,'])
    expect(words[0]!.startSec).toBeCloseTo(2.03, 2)
    expect(words[2]!.startSec).toBeCloseTo(2.99, 1)
    expect(words[2]!.endSec).toBeGreaterThan(3.6)
    words.slice(1).forEach((w, i) => expect(w.startSec).toBeGreaterThanOrEqual(words[i]!.endSec - 1e-9))
  })

  it('returns [] for garbage input', () => {
    expect(parseWhisperJson(null, 10)).toEqual([])
    expect(parseWhisperJson({}, 10)).toEqual([])
    expect(parseWhisperJson({ transcription: 'nope' }, 10)).toEqual([])
  })
})

it('asks for exact times only when it knows the size of the model', () => {
  expect(whisperArgs('m', 'a', 'o', 'pl').join(' ')).not.toContain('-dtw')
  const exact = whisperArgs('m', 'a', 'o', 'pl', 'small').join(' ')
  // the program ignores -dtw without -nfa, and -oj leaves the times out
  for (const part of ['-dtw small', '-nfa', '-ojf']) expect(exact).toContain(part)
})

describe('createUnavailableTranscriber', () => {
  it('throws the configured message', async () => {
    const t = createUnavailableTranscriber(WHISPER_NOT_CONFIGURED_MESSAGE)
    await expect(t.transcribe({ audioPath: 'x', durationSec: 1, workDir: 'y' })).rejects.toThrow(/whisper\.cpp/)
  })
})

describe('createWhisperCppTranscriber', () => {
  it('runs the program in the recording folder, reports progress and cleans up', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zoomies-whisper-'))
    try {
      // stands in for whisper-cli: checks its input like the real one and answers in its format
      const cli = join(dir, 'fake-whisper.mjs')
      await writeFile(cli, `import { readFileSync, writeFileSync } from 'node:fs'
const arg = (n) => process.argv[process.argv.indexOf(n) + 1]
const wav = readFileSync(arg('-f'))
if (wav.readUInt32LE(24) !== 16000 || wav.readUInt16LE(22) !== 1) process.exit(3)
if (readFileSync(arg('-m'), 'utf8') !== 'model') process.exit(4)
if (process.argv.includes('-dl')) {
  console.error('whisper_full_with_state: auto-detected language: es (p = 0.98)')
  process.exit(0)
}
if (arg('-l') !== 'es' || arg('-ml') !== '1' || !arg('--prompt').startsWith('Entonces')) process.exit(5)
const seconds = (wav.length - 44) / 32000
if (seconds < 2.9 || seconds > 3.1) process.exit(6) // 9 s, of which 6 are only silence
console.error('whisper_print_progress_callback: progress =  50%')
writeFileSync(arg('-of') + '.json', JSON.stringify({ transcription: [{ text: ' hola', offsets: { from: 0, to: 1000 } }, { text: ' adiós', offsets: { from: 1000, to: 2900 } }] }))
`)
      const rec = join(dir, 'grabación')
      await mkdir(rec)
      await writeFile(join(dir, 'model.bin'), 'model')
      const ffmpeg = resolveFfmpegPath()
      execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,4\\,4.5)+between(t\\,7.5\\,8)\\,0.3*sin(2000*t)\\,0):d=9:s=48000', '-ac', '2', join(rec, 'mic.wav')])
      const seen: number[] = []
      const words = await createWhisperCppTranscriber({ ffmpeg, cliPath: process.execPath, cliArgs: [cli], modelPath: join(dir, 'model.bin') }).transcribe({
        audioPath: join(rec, 'mic.wav'), durationSec: 9, workDir: rec, onProgress: (f) => seen.push(f)
      })
      expect(words.map((w) => w.text)).toEqual(['hola', 'adiós'])
      const times = words.flatMap((w) => [w.startSec, w.endSec])
      ;[4, 4.5, 7.5, 8].forEach((t, i) => expect(Math.abs(times[i]! - t), `${times}`).toBeLessThan(0.05))
      expect(seen).toEqual([0.5])
      expect(await readdir(rec)).toEqual(['mic.wav'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
