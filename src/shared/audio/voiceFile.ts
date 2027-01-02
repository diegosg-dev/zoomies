import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { RecordingMeta } from '../recording/io'
import { applyGains, evenGains, isNoisy, raiseForCleaning, VOICE_RATE, VoiceMeter, type VoiceWish } from './voice'
import { parseWav, wavHead } from './wav'

/**
 * The microphone without noise and evenly loud, as a file of its own next to the recorded one, which stays as
 * it is. Preview and export both use it. Made once for every choice; an hour takes about half a minute. Node only.
 */

export interface VoiceSound {
  /** in the recording's folder */
  file: string
  /** there was noise, and it was taken away */
  cleaned: boolean
}

/** Count this up when a voice sounds different than before, or recordings keep the old one. */
const VERSION = 1
const NAME = /^voice-\d+-[a-z]+\.(wav|json|tmp|part)$/

/** The noise filter's knowledge of voices, trained for speech with fans and computers around (see LICENSES.md). */
export function noiseModelPath(): string {
  const { resourcesPath } = process as { resourcesPath?: string }
  // in the packaged app, in one that was only built (out/main), and in the source
  const places = [...(resourcesPath ? [resolve(resourcesPath, 'voice.rnnn')] : []), ...['../../assets', '../../../assets'].map((up) => resolve(__dirname, up, 'voice.rnnn'))]
  const found = places.find((p) => existsSync(p))
  if (!found) throw new Error('The noise filter is missing. Reinstalling Zoomies should fix this.')
  return found
}

/** The rest stays in, about 14 dB lower: a room that is completely gone between two words is heard more than its noise. */
const CLEANED = 0.8

/**
 * The filter answers 10 ms late, and with leftovers of the memory, up to a loud bang, when the last piece is
 * not a whole one. So it gets whole pieces with silence at the end, and what is late is taken off the beginning.
 */
const cleaning = (raiseDb: number): string =>
  `volume=${raiseDb.toFixed(2)}dB,apad=pad_len=960,asetnsamples=n=480:p=1,arnndn=m=voice.rnnn:mix=${CLEANED},atrim=start_sample=480,volume=${(-raiseDb).toFixed(2)}dB`

/** Reads a sound file as one channel at 48 kHz; what `take` does is waited for, so that nothing piles up. */
async function listen(ffmpeg: string, file: string, take: (s: Int16Array) => void | Promise<unknown>, filter: string | null, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const proc = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-i', resolve(file),
    '-af', `aresample=${VOICE_RATE},aformat=sample_fmts=fltp:channel_layouts=mono${filter ? `,${filter}` : ''}`, '-f', 's16le', 'pipe:1'
  ], {
    // the filter cannot open a model by a path with a colon in it, such as C:\
    ...(filter ? { cwd: dirname(noiseModelPath()) } : {}), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  })
  const stop = (): void => void proc.kill()
  signal?.addEventListener('abort', stop, { once: true })
  let err = ''
  proc.stderr.on('data', (d: Buffer) => (err += d.toString()))
  const closed = new Promise<number>((res, rej) => {
    proc.on('error', rej)
    proc.on('close', (c) => res(c ?? 1))
  })
  closed.catch(() => undefined)
  try {
    const empty = Buffer.alloc(0)
    let odd: Buffer = empty
    for await (const d of proc.stdout as AsyncIterable<Buffer>) {
      const bytes = odd.length > 0 ? Buffer.concat([odd, d]) : d
      const whole = bytes.length & ~1
      odd = whole < bytes.length ? Buffer.from(bytes.subarray(whole)) : empty
      if (whole === 0) continue
      const samples = (bytes.byteOffset & 1) === 0
        ? new Int16Array(bytes.buffer, bytes.byteOffset, whole >> 1)
        : new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + whole) as ArrayBuffer)
      await take(samples)
    }
    const code = await closed
    signal?.throwIfAborted()
    if (code !== 0) throw new Error(`the voice could not be prepared (${code}): ${err.trim()}`)
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
  }
}

/** Writes 16-bit samples of one channel as they come. */
async function writeWav(path: string, make: (put: (s: Int16Array) => Promise<unknown>) => Promise<void>): Promise<void> {
  const out = await open(path, 'w')
  try {
    let at = 44
    await make(async (s) => {
      await out.write(Buffer.from(s.buffer, s.byteOffset, s.byteLength), 0, s.byteLength, at)
      at += s.byteLength
    })
    await out.write(wavHead(1, VOICE_RATE, at - 44), 0, 44, 0)
  } finally {
    await out.close()
  }
}

/** Stream our own 48 kHz mono s16le temp WAV directly without spawning a third ffmpeg process. */
async function readMonoWav(file: string, take: (s: Int16Array) => void | Promise<unknown>, signal?: AbortSignal): Promise<void> {
  const fh = await open(file, 'r')
  try {
    const { size } = await fh.stat()
    const chunkBytes = 512 * 1024
    const buf = Buffer.allocUnsafe(chunkBytes)
    let pos = 44
    while (pos < size) {
      signal?.throwIfAborted()
      const want = Math.min(chunkBytes, size - pos)
      const { bytesRead } = await fh.read(buf, 0, want, pos)
      const whole = bytesRead & ~1
      if (whole === 0) break
      pos += whole
      await take(new Int16Array(buf.buffer, buf.byteOffset, whole >> 1))
    }
  } finally {
    await fh.close()
  }
}

/** Fast direct reader for 48 kHz 16-bit PCM WAV files (skips spawning ffmpeg, ~2-10x faster and ~60 MB less RAM). */
async function readWav48kMono(
  file: string,
  take: (s: Int16Array) => void | Promise<unknown>,
  signal?: AbortSignal
): Promise<boolean> {
  if (!file.toLowerCase().endsWith('.wav')) return false
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(file, 'r')
    const { size } = await fh.stat()
    const headLen = Math.min(4096, size)
    const head = Buffer.allocUnsafe(headLen)
    const { bytesRead } = await fh.read(head, 0, headLen, 0)
    const headView = head.subarray(0, bytesRead)
    const wav = parseWav(headView, size)
    const dv = new DataView(headView.buffer, headView.byteOffset, headView.byteLength)
    let isPcm = false
    for (let at = 12; at + 8 <= headView.length; ) {
      const sz = dv.getUint32(at + 4, true)
      if (headView[at] === 0x66 && headView[at + 1] === 0x6d && headView[at + 2] === 0x74 && headView[at + 3] === 0x20) {
        isPcm = dv.getUint16(at + 8, true) === 1
        break
      }
      at = at + 8 + sz + (sz & 1)
    }
    if (!isPcm || wav.sampleRate !== VOICE_RATE || (wav.channels !== 1 && wav.channels !== 2)) return false
    const ch = wav.channels
    const frameBytes = wav.frameBytes
    const chunkFrames = Math.max(1, Math.floor((512 * 1024) / frameBytes))
    const buf = Buffer.allocUnsafe(chunkFrames * frameBytes)
    const mono = ch === 2 ? new Int16Array(chunkFrames) : null
    let pos = wav.dataStart
    let remainingBytes = wav.frames * frameBytes
    while (remainingBytes >= frameBytes) {
      signal?.throwIfAborted()
      const want = Math.min(buf.length, Math.floor(remainingBytes / frameBytes) * frameBytes)
      const { bytesRead: n } = await fh.read(buf, 0, want, pos)
      const frames = Math.floor(n / frameBytes)
      if (frames <= 0) break
      const usedBytes = frames * frameBytes
      pos += usedBytes
      remainingBytes -= usedBytes
      if (ch === 1) {
        await take(new Int16Array(buf.buffer, buf.byteOffset, frames))
      } else {
        const s16 = new Int16Array(buf.buffer, buf.byteOffset, frames * 2)
        const dst = mono!
        for (let i = 0, j = 0; i < frames; i++, j += 2) {
          dst[i] = (s16[j]! + s16[j + 1]!) >> 1
        }
        await take(frames === chunkFrames ? dst : dst.subarray(0, frames))
      }
    }
    return true
  } catch (e) {
    if (signal?.aborted) throw e
    return false
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

async function listenPlain(
  ffmpeg: string,
  file: string,
  take: (s: Int16Array) => void | Promise<unknown>,
  signal?: AbortSignal
): Promise<void> {
  if (await readWav48kMono(file, take, signal)) return
  await listen(ffmpeg, file, take, null, signal)
}

/** Make the voice of `from` at `to`. Says whether noise was taken away. */
export async function makeVoice(ffmpeg: string, from: string, to: string, wish: VoiceWish, signal?: AbortSignal): Promise<boolean> {
  const quiet = to.replace(/\.[a-z]+$/, '.tmp')
  try {
    const recorded = new VoiceMeter()
    let length = 0
    await listenPlain(ffmpeg, from, (s) => {
      length += s.length
      recorded.push(s)
    }, signal)
    let levels = recorded.result()
    let cleaned = false
    if (wish.clean) {
      const meter = new VoiceMeter()
      let seen = 0
      await writeWav(quiet, (put) => listen(ffmpeg, from, (s) => {
        // the silence that was added at the end
        const mine = s.subarray(0, Math.max(0, length - seen))
        seen += s.length
        meter.push(mine)
        return put(mine)
      }, cleaning(raiseForCleaning(levels)), signal))
      const after = meter.result()
      cleaned = isNoisy(levels, after)
      if (cleaned) levels = after
    }
    if (cleaned && !wish.even) {
      await rename(quiet, to)
      return true
    }
    const gains = wish.even ? evenGains(levels) : null
    let at = 0
    await writeWav(to, (put) => {
      const take = (s: Int16Array): Promise<unknown> | void => {
        if (gains) applyGains(s, at, gains)
        at += s.length
        return put(s)
      }
      return cleaned ? readMonoWav(quiet, take, signal) : listenPlain(ffmpeg, from, take, signal)
    })
    return cleaned
  } finally {
    await rm(quiet, { force: true }).catch(() => undefined)
  }
}

const making = new Map<string, Promise<VoiceSound | null>>()

/** The voice of a recording as it should be heard. Null: as it was recorded, or there is none. */
export function voiceSound(ffmpeg: string, dir: string, { manifest }: RecordingMeta, wish: VoiceWish): Promise<VoiceSound | null> {
  const { micAudio } = manifest.files
  if (!micAudio || (!wish.clean && !wish.even) || !existsSync(join(dir, micAudio))) return Promise.resolve(null)
  const name = `voice-${VERSION}-${wish.clean ? 'c' : ''}${wish.even ? 'e' : ''}`
  const key = join(dir, name)
  let found = making.get(key)
  if (!found) {
    found = find(ffmpeg, dir, micAudio, name, `${manifest.createdAt}|${manifest.durationSec}`, wish).finally(() => making.delete(key))
    making.set(key, found)
  }
  return found
}

async function find(ffmpeg: string, dir: string, mic: string, name: string, of: string, wish: VoiceWish): Promise<VoiceSound> {
  const [file, about] = [`${name}.wav`, `${name}.json`]
  try {
    const saved = JSON.parse(await readFile(join(dir, about), 'utf8')) as { of?: unknown; cleaned?: unknown }
    if (saved.of === of && existsSync(join(dir, file))) return { file, cleaned: saved.cleaned === true }
  } catch {
    // not made yet
  }
  const part = join(dir, `${name}.part`)
  try {
    const cleaned = await makeVoice(ffmpeg, join(dir, mic), part, wish)
    await rename(part, join(dir, file))
    await writeFile(join(dir, about), JSON.stringify({ of, cleaned }) + '\n', 'utf8')
    // of another choice; one that is still being played stays until the next time
    for (const f of await readdir(dir)) if (NAME.test(f) && f !== file && f !== about) await rm(join(dir, f), { force: true }).catch(() => undefined)
    return { file, cleaned }
  } finally {
    await rm(part, { force: true }).catch(() => undefined)
  }
}
