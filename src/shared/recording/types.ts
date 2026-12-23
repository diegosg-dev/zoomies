export interface ScreenSize {
  width: number
  height: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface RecordingManifest {
  version: 1
  app: 'punchin'
  createdAt: string
  durationSec: number
  /** 'recording' = capture in progress or crashed (recoverable); 'complete' = finished cleanly */
  status?: 'recording' | 'complete'
  screen: ScreenSize & { scaleFactor: number }
  files: {
    video: string
    micAudio: string | null
    systemAudio: string | null
    webcam: string | null
    events: string
    /**
     * Scripted speech for GENERATED test recordings only (never written by a
     * real capture). Lets the fake transcriber produce deterministic words.
     */
    speechScript?: string
  }
  /** frames per second the screen was captured at */
  fps?: number
  /** seconds between the first screen frame and the first webcam frame (webcam later = positive) */
  webcamOffsetSec?: number
  /** the capture could not leave the mouse pointer out, so none is drawn on top */
  cursorInVideo?: boolean
}

export type MouseButton = 'left' | 'right' | 'middle'

/**
 * One timestamped input event, on the same clock as the video (seconds since
 * record start). Privacy rule: which keys were typed is NEVER recorded.
 * A `typing` event records only that typing happened, and when.
 */
export type RecordedEvent =
  | { t: number; type: 'move'; x: number; y: number }
  | { t: number; type: 'down'; x: number; y: number; button: MouseButton }
  | { t: number; type: 'up'; x: number; y: number; button: MouseButton }
  | { t: number; type: 'click'; x: number; y: number; button: MouseButton }
  | { t: number; type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { t: number; type: 'typing' }
  | { t: number; type: 'window'; id: string; title: string; bounds: Rect }

export interface EventsFile {
  version: 1
  clock: 'seconds-since-record-start'
  events: RecordedEvent[]
}

export interface ZoomEdit {
  id: string
  startSec: number
  endSec: number
  center: { x: number; y: number }
  scale: number
  disabled?: boolean
}

export interface BackgroundStyle {
  color: string
  paddingPx: number
  cornerRadiusPx: number
  /** 'gradient' and 'solid' are made from the color; 'blur' = darkened blurred copy of the frame */
  backdrop?: Backdrop
}

export type Backdrop = 'gradient' | 'blur' | 'solid'
export const DEFAULT_BACKGROUND_COLOR = '#5b5fd9'

/** One transcribed word on the recording's original timeline. */
export interface CaptionWord {
  text: string
  startSec: number
  endSec: number
}

/**
 * One caption shown at the bottom of the video. `text` is what is drawn and
 * exported to SRT. `words` carries per-word timings for karaoke-style
 * highlighting; it is null after the text was edited by hand (timings would
 * be fabricated), and the whole segment then renders without highlighting.
 */
export interface CaptionSegment {
  id: string
  startSec: number
  endSec: number
  text: string
  words: CaptionWord[] | null
}

export interface CaptionsSettings {
  enabled: boolean
  segments: CaptionSegment[]
}

/**
 * All user edits live here. The raw recording is never altered; an empty
 * `zooms` list means "fully automatic" and every edit can be undone.
 */
export interface ProjectFile {
  version: 1
  zooms: ZoomEdit[]
  background: BackgroundStyle
  /** automatic silence cutting at export (default true) */
  cutSilences?: boolean
  /**
   * Global multiplier on the automatic zoom level (default 1). Applies only
   * to zooms without an explicit per-zoom scale override.
   */
  zoomStrength?: number
  /** burned-in captions + SRT export; absent means no captions */
  captions?: CaptionsSettings
  /** shape of the exported video; vertical is for Shorts (default '16:9', the whole screen) */
  aspect?: '16:9' | '9:16'
  /** webcam bubble overlay (default enabled when a webcam track exists) */
  webcamBubble?: { enabled: boolean }
}

export const defaultProjectFile = (): ProjectFile => ({
  version: 1,
  zooms: [],
  background: { color: DEFAULT_BACKGROUND_COLOR, paddingPx: 48, cornerRadiusPx: 20, backdrop: 'gradient' },
  cutSilences: true
})
