import type { ScreenSize } from '../shared/recording/types'
import { avcCodec } from '../shared/render/segments'
import { DelayedVideo } from './delayed'

/** Chromium has it, the type library does not. */
declare const MediaStreamTrackProcessor: new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: ReadableStream<VideoFrame> }

const FPS = 30
const BITRATE = 10_000_000
const KEY_EVERY_SEC = 2
/** A face that stands still is worse than none. */
const FROZEN_SEC = 1.5

/**
 * The camera, shown as late as the screen. Asks for the same picture as a
 * recording does, because both share the camera when they run together.
 */
export class LiveCamera {
  readonly video = new DelayedVideo()
  readonly size: ScreenSize
  private encoder: VideoEncoder | null = null
  private keyAt = -Infinity

  private constructor(track: MediaStreamTrack, size: ScreenSize, private readonly clock: () => number) {
    this.size = size
    void this.read(new MediaStreamTrackProcessor({ track, maxBufferSize: 2 }).readable.getReader())
  }

  /** `clock`: seconds on the clock of the main process */
  static async open(id: string, clock: () => number): Promise<LiveCamera> {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { ...(id === 'default' ? {} : { deviceId: { exact: id } }), width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: FPS } }
    })
    const track = stream.getVideoTracks()[0]!
    const { width = 0, height = 0 } = track.getSettings()
    if (!width || !height) throw new Error('The camera shows no picture.')
    return new LiveCamera(track, { width: 2 * Math.floor(width / 2), height: 2 * Math.floor(height / 2) }, clock)
  }

  /** The face at moment t; null when there is none. */
  at(t: number): VideoFrame | null {
    const f = this.video.at(t)
    return f && t - f.timestamp / 1e6 < FROZEN_SEC ? f : null
  }

  private async read(frames: ReadableStreamDefaultReader<VideoFrame>): Promise<void> {
    for (;;) {
      const { value: taken, done } = await frames.read()
      if (done) return
      const t = this.clock()
      const frame = new VideoFrame(taken, { timestamp: Math.round(t * 1e6) })
      taken.close()
      try {
        this.encoder ??= this.start()
        // a picture left out does no harm, a queue that grows does
        if (this.encoder.encodeQueueSize < 4) {
          const keyFrame = t - this.keyAt >= KEY_EVERY_SEC
          if (keyFrame) this.keyAt = t
          this.encoder.encode(frame, { keyFrame })
        }
      } catch (e) {
        console.error('camera:', e)
        this.encoder = null
      } finally {
        frame.close()
      }
    }
  }

  private start(): VideoEncoder {
    this.keyAt = -Infinity
    const { width, height } = this.size
    const mine = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig) this.video.configure({ ...meta.decoderConfig, optimizeForLatency: true })
        this.video.add({ t: chunk.timestamp / 1e6, key: chunk.type === 'key', data: chunk })
      },
      error: (e) => {
        console.error('camera:', e)
        if (this.encoder === mine) this.encoder = null // the next picture starts another one
      }
    })
    mine.configure({ codec: avcCodec(width, height, FPS, BITRATE), width, height, bitrate: BITRATE, framerate: FPS, latencyMode: 'realtime' })
    return mine
  }
}
