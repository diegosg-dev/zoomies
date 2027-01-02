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
  app: 'zoomies'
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
  /**
   * Seconds between the first screen frame and the first webcam frame (webcam later = positive). Recordings from before
   * 0.21.0 have it 0.15 to 0.4 s too late, different each time: ProjectFile.cameraEarlierSec corrects that.
   */
  webcamOffsetSec?: number
  /** the camera was lost at this moment of the recording, long before its end */
  webcamEndSec?: number
  /** made out of a video from somewhere else: nobody listened to the mouse */
  imported?: boolean
  /** only the camera was filmed: the screen video is an empty picture as long as the recording */
  cameraOnly?: boolean
  /** the capture could not leave the mouse pointer out, so none is drawn on top */
  cursorInVideo?: boolean
  /** when much of the screen changed, by whatever cause: a video playing there moves no mouse */
  busy?: TimeRange[]
  /**
   * When something was being shown: with the pointer, by zooming, or by what ran on the screen. Pauses
   * in the talking are not cut out there. Absent in recordings from before 0.12.1, whose cuts stay as they were.
   */
  shown?: TimeRange[]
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
  /**
   * The window the user works in from now on, and the control in it that was clicked. A real recording never
   * has a title: titles can be private. Only made-up recordings do.
   */
  | { t: number; type: 'window'; id: string; title?: string; bounds: Rect; control?: Rect }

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
  /** made by the user, not found by the planner */
  added?: boolean
  /** startSec/endSec were changed by hand; otherwise the planner's times count */
  moved?: boolean
  /** the camera stays on `center` instead of following the pointer */
  still?: boolean
  /** the camera cuts there and back instead of moving */
  instant?: boolean
  /** a magnifying glass over the spot; the camera itself does not move */
  glass?: boolean
}

export const ZOOM_SPEEDS = ['calm', 'normal', 'quick', 'instant'] as const
export type ZoomSpeed = (typeof ZOOM_SPEEDS)[number]

/** How the camera moves. Everything absent means the normal value. */
export interface MotionSettings {
  speed?: ZoomSpeed
  /** motion blur, 0 = none, 1 = normal */
  blur?: number
  /** automatic zooms: seconds the camera is there before the click (normally 0) */
  leadSec?: number
  /** automatic zooms: seconds it stays after the last click (normally NORMAL_STAY_SEC) */
  staySec?: number
}
export const NORMAL_STAY_SEC = 2.5

export interface BackgroundStyle {
  color: string
  paddingPx: number
  cornerRadiusPx: number
  /**
   * 'gradient' and 'solid' are made from the color, 'wallpaper' is one of the
   * built-in ones, 'image' a picture of the user's, 'blur' = darkened blurred
   * copy of the frame
   */
  backdrop?: Backdrop
  /** id of the built-in wallpaper */
  wallpaper?: string
  /** file name inside the recording folder */
  image?: string
}

export const BACKDROPS = ['wallpaper', 'gradient', 'solid', 'blur', 'image'] as const
export type Backdrop = (typeof BACKDROPS)[number]

export const ASPECTS = ['16:9', '9:16', '1:1', '4:5'] as const
/** '16:9' stands for the shape of the recorded screen, whatever it is exactly */
export type VideoAspect = (typeof ASPECTS)[number]

export const CORNERS = ['tl', 'tr', 'bl', 'br'] as const
export type Corner = (typeof CORNERS)[number]

export interface TimeRange {
  start: number
  end: number
}

/** Who fills the picture: the screen with the small camera on it, both next to each other, or the camera alone. */
export const VIEWS = ['face', 'side', 'screen'] as const
export type SceneView = (typeof VIEWS)[number]

/** A stretch of the recording whose view the user chose. */
export interface ViewRange extends TimeRange {
  view: SceneView
}

/** For a stretch of the recording the camera is somewhere else, or closer. What is absent stays as in the rest of the video. */
export interface CameraMove extends TimeRange {
  /** where the small camera rests; next to the screen, the left or right of it is the camera's side */
  corner?: Corner
  /** of the small camera, 1 = normal */
  size?: number
  /** the small camera is away; it has no effect while the camera fills the picture or a part of it */
  hidden?: boolean
  /** how close the camera's picture is, 1 = all of it */
  closer?: number
  /** what it gets closer to, in parts of the camera's own picture; absent = FACE_AT */
  aim?: { x: number; y: number }
}
/** where a face usually is in the picture of a webcam */
export const FACE_AT = { x: 0.5, y: 0.42 }
export const MOST_CLOSER = 3

/** Where a new part of the video begins, in original time. */
export interface Chapter {
  at: number
  title: string
}

/** A picture or video on top of the video for a while, from a file in the recording's folder. Times are original times. */
export interface Overlay extends TimeRange {
  id: string
  file: string
  kind: 'image' | 'video'
  /** size of the file's own picture */
  width: number
  height: number
  /** length of its video */
  lengthSec?: number
  /** parts of it can be seen through, so it gets no frame and no shadow */
  transparent?: boolean
  /** its middle and its width as parts (0..1) of the finished picture; absent = it fills all of it */
  place?: { x: number; y: number; w: number }
  /** the small camera stays on top of it */
  camera?: boolean
}

/** A place of the recorded screen that nobody may read. It is blurred before anything else is drawn. Original time. */
export interface HiddenArea extends TimeRange {
  id: string
  /** pixels of the recorded screen, from its top left corner */
  x: number
  y: number
  w: number
  h: number
}

/** How words on top of the video look: on a dark label, bare, or on a card of their own that covers the picture. */
export const TEXT_LOOKS = ['label', 'plain', 'card'] as const
export type TextLook = (typeof TEXT_LOOKS)[number]
/** letters */
export const MOST_TEXT_ON_TOP = 200

/** Words on top of the video for a while. Original time. */
export interface TextOnTop extends TimeRange {
  id: string
  /** a new line stays one; longer lines are broken by themselves */
  text: string
  look: TextLook
  /** its middle, as parts (0..1) of the finished picture; a card has its words in the middle */
  x: number
  y: number
  /** 1 = normal */
  size?: number
}
export const TEXT_AT = { x: 0.5, y: 0.14 }

/** What points at a place of the screen: a frame around it, an arrow to it, or everything else gets darker. */
export const MARK_KINDS = ['box', 'arrow', 'spotlight'] as const
export type MarkKind = (typeof MARK_KINDS)[number]
export const DEFAULT_MARK_COLOR = '#ff5a36'

/** It belongs to a place of the recorded screen, so it moves and grows with every zoom. Original time. */
export interface Mark extends TimeRange {
  id: string
  kind: MarkKind
  /** the place it shows, in pixels of the recorded screen, from its top left corner */
  x: number
  y: number
  w: number
  h: number
  /** absent = DEFAULT_MARK_COLOR; a spotlight has none */
  color?: string
}

/** A stretch where the sound is quieter or louder than in the rest of the video. What is absent stays as there. Original time. */
export interface VolumeRange extends TimeRange {
  /** times the loudness of the whole video, 0 = silent */
  mic?: number
  system?: number
}
export const MOST_VOLUME = 2

/** A stretch that goes by faster, without its sound: something is loading, and nobody speaks. Original time. */
export interface SpeedRange extends TimeRange {
  /** 2 = twice as fast */
  rate: number
}
export const SPEED_RATES = [2, 4, 8, 16] as const
export const MOST_RATE = 16

export interface WebcamStyle {
  enabled: boolean
  /** 1 = normal */
  size?: number
  /** where it rests while the camera is not zoomed in (default 'br') */
  corner?: Corner
  shape?: 'rounded' | 'circle'
  mirror?: boolean
}
export const MOST_EARLIER_SEC = 1
/** Where the camera's file begins, in seconds of the recording: as recorded, and corrected by the user. */
export const cameraStart = (manifest: Pick<RecordingManifest, 'webcamOffsetSec'>, project: Pick<ProjectFile, 'cameraEarlierSec'>): number =>
  (manifest.webcamOffsetSec ?? 0) - (project.cameraEarlierSec ?? 0)

export const DEFAULT_BACKGROUND_COLOR = '#5b5fd9'
export const DEFAULT_WALLPAPER = 'ember'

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
  /** attempts at a sentence that was then said again (captions/repeats.ts); found while listening */
  repeats?: TimeRange[]
  /** 1 = normal */
  size?: number
}

/** What the user wants changed at one place of the video, written down while watching it. */
export interface VideoComment {
  id: string
  /** in original time */
  start: number
  /** only if it is about a whole part */
  end?: number
  text: string
  /** what an AI program did about it; without one it is still open */
  answer?: string
}
/** letters */
export const MOST_COMMENT = 1000

/**
 * All user edits live here. The raw recording is never altered; an empty
 * `zooms` list means "fully automatic" and every edit can be undone.
 */
export interface ProjectFile {
  version: 1
  zooms: ZoomEdit[]
  background: BackgroundStyle
  /** false: only zooms made by hand (default true) */
  autoZoom?: boolean
  /** automatic silence cutting at export (default true) */
  cutSilences?: boolean
  /** leave out what was said again right after (default true); only known once there are captions */
  cutRepeats?: boolean
  /**
   * Global multiplier on the automatic zoom level (default 1). Applies only
   * to zooms without an explicit per-zoom scale override.
   */
  zoomStrength?: number
  motion?: MotionSettings
  /** burned-in captions + SRT export; absent means no captions */
  captions?: CaptionsSettings
  /** size for captions that are still to be made */
  captionSize?: number
  /** shape of the exported video (default '16:9', the whole screen) */
  aspect?: VideoAspect
  /** webcam bubble overlay (default enabled when a webcam track exists) */
  webcamBubble?: WebcamStyle
  /** seconds the camera's picture is shown earlier than recorded, because the lips came after the voice (default 0) */
  cameraEarlierSec?: number
  /** the view changes by itself: the camera alone while the screen stands still (default false: always the screen) */
  autoViews?: boolean
  /** views the user chose, in original time; they never overlap */
  views?: ViewRange[]
  /** when the camera is somewhere else than in the rest of the video, in original time; they never overlap */
  cameraMoves?: CameraMove[]
  /** name given by the user */
  title?: string
  /** the later ones lie on top */
  overlays?: Overlay[]
  /** what is blurred on the recorded screen */
  hidden?: HiddenArea[]
  /** words on top; the later ones lie on top */
  texts?: TextOnTop[]
  /** what points at a place of the screen */
  marks?: Mark[]
  /** where the sound is quieter or louder; they never overlap */
  volumes?: VolumeRange[]
  /** what goes by faster; they never overlap */
  speeds?: SpeedRange[]
  /** when the mistake key was pressed while recording, in original time; what was cut because of it is in `cuts` */
  mistakes?: number[]
  /** in order of time; written into the video, and ready for its description */
  chapters?: Chapter[]
  /** in order of time; never seen in the video */
  comments?: VideoComment[]
  /** the part of the recording that is used, in original time */
  trim?: TimeRange
  /** ranges removed by hand, in original time */
  cuts?: TimeRange[]
  /** automatic cuts overlapping these ranges are not made */
  keep?: TimeRange[]
  cursor?: { size?: number; hidden?: boolean; clicks?: boolean }
  /**
   * Loudness, 1 = normal. `clean`: noise between the words is taken off the microphone, `even`: it is as loud as in
   * other videos, and evenly so; both default true.
   */
  narration?: import('../audio/narration').Narration
  audio?: { mic?: number; system?: number; clean?: boolean; even?: boolean }
}

export const defaultProjectFile = (): ProjectFile => ({
  version: 1,
  zooms: [],
  background: { color: DEFAULT_BACKGROUND_COLOR, paddingPx: 48, cornerRadiusPx: 20, backdrop: 'wallpaper', wallpaper: DEFAULT_WALLPAPER },
  cutSilences: true
})
