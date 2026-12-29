import type { CutRange } from './audio/silence'
import type { RecordingMedia } from './ipc'
import type { RecordingMeta } from './recording/io'
import type { VideoAspect } from './render/scenePlan'
import type { ScreenSize, SpeedRange } from './recording/types'

/**
 * The engine is a hidden window. It does the two jobs that need a browser:
 * recording microphone, webcam and system audio, and drawing + encoding the
 * finished picture on the graphics card. This is the contract between it and
 * the main process.
 */

export interface TrackRequest {
  /** device ids; null = do not record */
  mic: string | null
  webcam: string | null
  systemAudio: boolean
  /** the clock that stamps a camera's pictures (since the computer was started), minus the wall clock, in ms; pages cannot read it */
  ticksMinusWallMs: number
}

export type TrackName = 'mic' | 'webcam' | 'systemAudio'
export type StartedTracks = Partial<Record<TrackName, number>>

export interface RenderRequest {
  meta: RecordingMeta
  media: RecordingMedia
  cuts: CutRange[]
  /** what goes by faster */
  speeds: SpeedRange[]
  out: ScreenSize
  fps: number
  /** a constant frame rate: pictures that look like the one before are written too */
  steady?: boolean
  aspect: VideoAspect
  /** skip hardware encoding, after it has failed once */
  software: boolean
}

export interface EncoderFormat {
  width: number
  height: number
  fps: number
  software: boolean
}

/** Single pictures of the finished video, or of the bare recording (`raw`). */
export interface StillsRequest extends Omit<RenderRequest, 'fps' | 'steady'> {
  /** moments of the recording, in order */
  at: number[]
  raw: boolean
  /** for a file that is kept: as little as possible is lost */
  best?: boolean
  /** all of them numbered on one picture, this many next to each other; `out` is then the size of each */
  columns?: number
}

export interface EngineMethods {
  /** returns the wall clock at which each track started */
  startTracks(req: TrackRequest): Promise<StartedTracks>
  stopTracks(): Promise<void>
  /** start encoders for an export that will probably come */
  prepare(format: EncoderFormat): Promise<void>
  render(req: RenderRequest): Promise<{ frames: number }>
  cancelRender(): Promise<void>
  /** one JPEG for each moment, or a single one with all of them */
  stills(req: StillsRequest): Promise<Uint8Array[]>
}

/** Where a piece of data belongs: a running track, or a position in the video being rendered. */
export type EngineSink =
  /** `from`: the camera was started again at this wall clock (ms) and goes on in another file */
  | { track: TrackName; from?: number }
  | { position: number }

export interface EngineBridge {
  onCall(handler: (method: keyof EngineMethods, arg: unknown) => Promise<unknown>): void
  write(sink: EngineSink, data: Uint8Array): Promise<void>
  /** `picture`: small JPEG of the frame being made */
  progress(done: number, total: number, picture?: Uint8Array): void
  /** loudness of the microphone, 0..1 */
  level(value: number): void
}
