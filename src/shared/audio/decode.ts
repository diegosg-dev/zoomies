import { spawn } from 'node:child_process'
import { LoudnessMeter } from './silence'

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

/** How loud an audio file is over time. Read as a stream, so its length does not matter. */
export async function measureLoudness(ffmpeg: string, file: string, sampleRate: number): Promise<LoudnessMeter> {
  const meter = new LoudnessMeter(sampleRate)
  let odd: Buffer = Buffer.alloc(0) // a piece can end in the middle of a sample
  await streamPcm(ffmpeg, file, sampleRate, (d) => {
    const bytes = Buffer.concat([odd, d])
    const whole = bytes.length & ~1
    odd = bytes.subarray(whole)
    meter.push(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + whole) as ArrayBuffer))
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
