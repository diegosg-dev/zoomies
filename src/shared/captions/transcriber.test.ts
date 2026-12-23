import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSpeechScriptTranscriber,
  createUnavailableTranscriber,
  parseWhisperJson,
  parseWhisperTimestamp,
  WHISPER_NOT_CONFIGURED_MESSAGE
} from './transcriber'

let dir = ''
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('createSpeechScriptTranscriber (fake, generated recordings)', () => {
  it('reads scripted words from speech.json, sorted by time', async () => {
    dir = await mkdtemp(join(tmpdir(), 'punchin-transcriber-test-'))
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
    dir = await mkdtemp(join(tmpdir(), 'punchin-transcriber-test-'))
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

  it('returns [] for garbage input', () => {
    expect(parseWhisperJson(null, 10)).toEqual([])
    expect(parseWhisperJson({}, 10)).toEqual([])
    expect(parseWhisperJson({ transcription: 'nope' }, 10)).toEqual([])
  })
})

describe('createUnavailableTranscriber', () => {
  it('throws the configured message', async () => {
    const t = createUnavailableTranscriber(WHISPER_NOT_CONFIGURED_MESSAGE)
    await expect(t.transcribe({ audioPath: 'x', durationSec: 1, workDir: 'y' })).rejects.toThrow(/whisper\.cpp/)
  })
})
