import { WaveformMeter } from '../shared/audio/loudness'
import { parseWav } from '../shared/audio/wav'

/** A recorded WAV file, read a few seconds at a time. */
export interface SoundFile {
  sampleRate: number
  /** null past the end */
  read(ctx: BaseAudioContext, fromSec: number, sec: number): Promise<AudioBuffer | null>
  /** how loud it is, `perSec` values per second, 0..1; null when `stopped` says so on the way */
  waveform(perSec: number, stopped: () => boolean): Promise<Float32Array | null>
}

const HEAD_BYTES = 4096
/** how much of the file is in memory while the waveform is made */
const WAVEFORM_BYTES = 1024 * 1024

const readBytes = async (url: string, from: number, count: number): Promise<{ bytes: Uint8Array; fileBytes: number }> => {
  const res = await fetch(url, { cache: 'no-store', headers: { Range: `bytes=${from}-${from + count - 1}` } })
  // anything but "partial content" would be the whole file
  if (res.status !== 206) {
    await res.body?.cancel()
    throw new Error(`could not read the sound (${res.status})`)
  }
  const fileBytes = Number(res.headers.get('Content-Range')?.split('/')[1])
  return { bytes: new Uint8Array(await res.arrayBuffer()), fileBytes }
}

export async function openSound(url: string): Promise<SoundFile> {
  const head = await readBytes(url, 0, HEAD_BYTES)
  const wav = parseWav(head.bytes, head.fileBytes)
  return {
    sampleRate: wav.sampleRate,
    async read(ctx, fromSec, sec) {
      const first = Math.round(fromSec * wav.sampleRate)
      const count = Math.min(Math.round((fromSec + sec) * wav.sampleRate), wav.frames) - first
      if (count <= 0) return null
      const { bytes } = await readBytes(url, wav.dataStart + first * wav.frameBytes, count * wav.frameBytes)
      const samples = new Int16Array(bytes.buffer, 0, count * wav.channels)
      const out = ctx.createBuffer(wav.channels, count, wav.sampleRate)
      for (let c = 0; c < wav.channels; c++) {
        const to = out.getChannelData(c)
        for (let i = 0; i < count; i++) to[i] = samples[i * wav.channels + c]! / 32768
      }
      return out
    },
    async waveform(perSec, stopped) {
      const meter = new WaveformMeter(Math.max(1, Math.ceil((wav.frames / wav.sampleRate) * perSec)), wav.frames)
      const step = Math.floor(WAVEFORM_BYTES / wav.frameBytes)
      for (let first = 0; first < wav.frames; first += step) {
        const count = Math.min(step, wav.frames - first)
        const { bytes } = await readBytes(url, wav.dataStart + first * wav.frameBytes, count * wav.frameBytes)
        if (stopped()) return null
        meter.push(new Int16Array(bytes.buffer, 0, count * wav.channels), wav.channels)
      }
      return meter.result()
    }
  }
}
