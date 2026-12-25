import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { LoudnessMeter } from './silence'
import { parseWav } from './wav'

export interface PcmAudio {
  samples: Int16Array
  sampleRate: number
}

/** Decode any audio file to mono s16le PCM via ffmpeg (separate program). Node-only. */
export async function decodeAudioPcm(ffmpeg: string, file: string, sampleRate = 44100): Promise<PcmAudio> {
  const chunks: Buffer[] = []
  await streamPcm(ffmpeg, file, sampleRate, (d) => chunks.push(d))
  const buf = Buffer.concat(chunks)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer
  return { samples: new Int16Array(ab), sampleRate }
}

/** Fast direct WAV reader for 16-bit PCM files (skips spawning ffmpeg, ~20x faster when opening a recording). */
async function measureWavDirectly(file: string, targetRate: number): Promise<LoudnessMeter | null> {
  if (!file.toLowerCase().endsWith('.wav')) return null
  let fh: Awaited<ReturnType<typeof open>> | null = null
  try {
    fh = await open(file, 'r')
    const { size } = await fh.stat()
    const headLen = Math.min(4096, size)
    const head = Buffer.allocUnsafe(headLen)
    const { bytesRead } = await fh.read(head, 0, headLen, 0)
    const headView = head.subarray(0, bytesRead)
    const wav = parseWav(headView, size)
    // Verify PCM format tag (1) and integer downsample ratio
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
    if (!isPcm || wav.sampleRate < targetRate || wav.sampleRate % targetRate !== 0) return null
    const step = wav.sampleRate / targetRate
    const ch = wav.channels
    const blockBytes = step * wav.frameBytes
    const meter = new LoudnessMeter(targetRate)
    // Read in ~1 MB chunks aligned to whole downsample blocks
    const chunkBlocks = Math.max(1, Math.floor((1024 * 1024) / blockBytes))
    const buf = Buffer.allocUnsafe(chunkBlocks * blockBytes)
    const mono = new Int16Array(chunkBlocks)
    let pos = wav.dataStart
    let remainingBytes = wav.frames * wav.frameBytes
    const inv = 1 / (step * ch)
    while (remainingBytes >= blockBytes) {
      const want = Math.min(buf.length, Math.floor(remainingBytes / blockBytes) * blockBytes)
      const { bytesRead: n } = await fh.read(buf, 0, want, pos)
      if (n < blockBytes) break
      const blocks = Math.floor(n / blockBytes)
      const usedBytes = blocks * blockBytes
      pos += usedBytes
      remainingBytes -= usedBytes
      const s16 = new Int16Array(buf.buffer, buf.byteOffset, usedBytes >> 1)
      const stride = step * ch
      for (let b = 0; b < blocks; b++) {
        let sum = 0
        const base = b * stride
        for (let k = 0; k < stride; k++) sum += s16[base + k]!
        mono[b] = Math.round(sum * inv)
      }
      meter.push(blocks === chunkBlocks ? mono : mono.subarray(0, blocks))
    }
    return meter
  } catch {
    return null
  } finally {
    await fh?.close().catch(() => undefined)
  }
}

/** How loud an audio file is over time. Read as a stream, so its length does not matter. */
export async function measureLoudness(ffmpeg: string, file: string, sampleRate: number): Promise<LoudnessMeter> {
  const direct = await measureWavDirectly(file, sampleRate)
  if (direct) return direct
  const meter = new LoudnessMeter(sampleRate)
  let odd: Buffer = Buffer.alloc(0) // a piece can end in the middle of a sample
  await streamPcm(ffmpeg, file, sampleRate, (d) => {
    const bytes = odd.length === 0 ? d : Buffer.concat([odd, d])
    const whole = bytes.length & ~1
    odd = whole < bytes.length ? Buffer.from(bytes.subarray(whole)) : Buffer.alloc(0)
    if (whole === 0) return
    const samples = (bytes.byteOffset & 1) === 0
      ? new Int16Array(bytes.buffer, bytes.byteOffset, whole >> 1)
      : new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + whole) as ArrayBuffer)
    meter.push(samples)
  })
  return meter
}

async function streamPcm(ffmpeg: string, file: string, sampleRate: number, take: (d: Buffer) => void): Promise<void> {
  const proc = spawn(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    file,
    '-f',
    's16le',
    '-ac',
    '1',
    '-ar',
    String(sampleRate),
    'pipe:1'
  ], { windowsHide: true })
  if (!proc.stdout) throw new Error('ffmpeg stdout unavailable')
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => {
    err += d.toString()
  })
  // listen before reading: the process may be gone by the time its output is read
  const closed = new Promise<number>((res, rej) => {
    proc.on('error', rej)
    proc.on('close', (c) => res(c ?? 1))
  })
  proc.stdout.on('data', take)
  const code = await closed
  if (code !== 0) throw new Error(`ffmpeg decode failed (exit ${code}): ${err}`)
}
