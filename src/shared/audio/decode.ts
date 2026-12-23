import { spawn } from 'node:child_process'

export interface PcmAudio {
  samples: Int16Array
  sampleRate: number
}

/** Decode any audio file to mono s16le PCM via ffmpeg (separate program). Node-only. */
export async function decodeAudioPcm(ffmpeg: string, file: string, sampleRate = 44100): Promise<PcmAudio> {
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
  ])
  if (!proc.stdout) throw new Error('ffmpeg stdout unavailable')
  const chunks: Buffer[] = []
  let err = ''
  proc.stderr?.on('data', (d: Buffer) => {
    err += d.toString()
  })
  // listen before reading: the process may be gone by the time its output is read
  const closed = new Promise<number>((res, rej) => {
    proc.on('error', rej)
    proc.on('close', (c) => res(c ?? 1))
  })
  proc.stdout.on('data', (d: Buffer) => chunks.push(d))
  const code = await closed
  if (code !== 0) throw new Error(`ffmpeg decode failed (exit ${code}): ${err}`)
  const buf = Buffer.concat(chunks)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer
  return { samples: new Int16Array(ab), sampleRate }
}
