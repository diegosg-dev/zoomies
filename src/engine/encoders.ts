import type { EncoderFormat } from '../shared/engineApi'
import { videoBitrate } from '../shared/render/scenePlan'
import { avcCodec, lanesFor } from '../shared/render/segments'

/**
 * Starting a video encoder takes Chromium up to half a second, the first one
 * several, and they start one after another. So a set of them is started while
 * the user is still choosing in the export window, and waits there.
 */

export interface LaneEncoder {
  encoder: VideoEncoder
  /** what a player needs to know before the first picture; comes with the very first one only */
  header: VideoDecoderConfig | null
  /** who gets the finished pictures; set before the first picture is handed in */
  onOutput: ((chunk: EncodedVideoChunk) => void) | null
  onError: ((e: Error) => void) | null
}

/** An encoder holds memory on the graphics card, so nobody waits for an export forever. */
const KEEP_MS = 90_000

let kept: { key: string; lanes: Promise<LaneEncoder[]> } | null = null
let timer = 0

const keyOf = (f: EncoderFormat): string => [f.width, f.height, f.fps, f.software].join()

/** The parts of a video share one header, so their encoders have to agree on it. */
const headerOf = ({ header }: LaneEncoder): Uint8Array => {
  const d = header!.description!
  return ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d as ArrayBuffer)
}

export const closeEncoders = (lanes: LaneEncoder[]): void => {
  for (const { encoder } of lanes) if (encoder.state !== 'closed') encoder.close()
}

async function start(f: EncoderFormat, warmup: OffscreenCanvas): Promise<LaneEncoder> {
  let failed: Error | null = null
  const lane: LaneEncoder = {
    encoder: new VideoEncoder({
      output: (chunk, meta) => {
        lane.header ??= meta?.decoderConfig ?? null
        lane.onOutput?.(chunk)
      },
      error: (e) => {
        failed = e
        lane.onError?.(e)
      }
    }),
    header: null,
    onOutput: null,
    onError: null
  }
  const bitrate = videoBitrate(f.width, f.height, f.fps)
  lane.encoder.configure({
    codec: avcCodec(f.width, f.height, f.fps, bitrate),
    width: f.width,
    height: f.height,
    bitrate,
    framerate: f.fps,
    hardwareAcceleration: f.software ? 'prefer-software' : 'no-preference'
  })
  // it only really starts when it gets a picture; nobody listens yet, so this one is dropped
  const frame = new VideoFrame(warmup, { timestamp: 0, alpha: 'discard' })
  lane.encoder.encode(frame, { keyFrame: true })
  frame.close()
  await lane.encoder.flush()
  if (failed) throw failed
  if (!lane.header?.description) throw new Error('the encoder did not describe its video')
  return lane
}

async function startAll(f: EncoderFormat): Promise<LaneEncoder[]> {
  const memoryGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  const count = lanesFor(f.width, f.height, navigator.hardwareConcurrency, memoryGb, f.software)
  const warmup = new OffscreenCanvas(f.width, f.height)
  if (!warmup.getContext('2d', { alpha: false })) throw new Error('canvas is not available')
  try {
    const started = await Promise.allSettled(Array.from({ length: count }, () => start(f, warmup)))
    const lanes = started.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []))
    // some graphics cards allow only a few encoders at a time: go on with those that started
    if (lanes.length === 0) throw (started[0] as PromiseRejectedResult).reason
    const alike = lanes.filter((l) => String(headerOf(l)) === String(headerOf(lanes[0]!)))
    closeEncoders(lanes.filter((l) => !alike.includes(l)))
    return alike
  } finally {
    warmup.width = 0
    warmup.height = 0
  }
}

function drop(): void {
  window.clearTimeout(timer)
  void kept?.lanes.then(closeEncoders, () => undefined)
  kept = null
}

/** Have encoders ready for an export that will probably come. */
export async function prepareEncoders(f: EncoderFormat): Promise<void> {
  if (kept?.key !== keyOf(f)) {
    drop()
    kept = { key: keyOf(f), lanes: startAll(f) }
  }
  window.clearTimeout(timer)
  timer = window.setTimeout(drop, KEEP_MS)
  // if it does not work, the export itself will say so
  await kept.lanes.catch(() => undefined)
}

/** Running encoders for one export, which has to close them. */
export async function takeEncoders(f: EncoderFormat): Promise<LaneEncoder[]> {
  const ready = kept?.key === keyOf(f) ? kept.lanes : null
  if (ready) kept = null
  else drop()
  window.clearTimeout(timer)
  const lanes = ready ? await ready.catch(() => null) : null
  // the graphics driver may have stopped them in the meantime
  if (lanes?.every((l) => l.encoder.state === 'configured')) return lanes
  if (lanes) closeEncoders(lanes)
  return startAll(f)
}
