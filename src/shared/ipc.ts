import type { AssistantId } from './ai/assistant'
import type { Preference } from './ai/preferences'
import type { CaptureSettings, CaptureSource } from './capture/capture'
import type { AdoptedOverlay } from './ai/apply'
import type { CutRange } from './audio/silence'
import type { VoiceWish } from './audio/voice'
import type { RecordingMeta } from './recording/io'
import type { MotionSettings, ProjectFile, RecordingManifest, Rect, SceneView, ScreenSize, TimeRange, ZoomSpeed } from './recording/types'
import type { SavedStyle, StyleParts } from './recording/styles'
import type { PlanChange, PlanList } from './plans'
import type { Topic } from './recorder/topics'
import type { UiAction } from './recorder/uiState'
import type { HeldZoom, LiveInput } from './planner/liveCamera'
import type { CameraState } from './planner/zoomPlanner'
import type { StreamInput } from './stream/director'
import type { FlvPacket } from './stream/flv'
import type { UpdateStatus } from './update'

export interface RecordingInfo {
  dir: string
  manifest: RecordingManifest
}

/** A recording as the library shows it. */
export interface LibraryItem extends RecordingInfo {
  /** name given by the user */
  title: string | null
  /** picture for its card; `version` in the address changes with the picture */
  poster: string | null
  /** length of the finished video as last seen in the editor */
  videoSec: number | null
  /** when a finished video was last made from it; not known for those from before this was noted */
  exportedAt: string | null
}

export interface ExportOptions {
  /** along the short side: 720, 1080, 1440 or 2160 */
  size: number
  fps: number
  /** every picture is in the file, also those that look like the one before; for editing programs */
  steady?: boolean
}

export interface ExportProgress {
  dir: string
  done: number
  total: number
  /** now and then: a small JPEG of the frame being made */
  picture?: Uint8Array
}

export interface ExportResult {
  outPath: string
  srtPath: string | null
  /** lines for the description of the video; null = it has no chapters */
  chapters: string | null
  bytes: number
}

/** Playable media URLs (zoomies-media:// scheme) for a recording's files. */
export interface RecordingMedia {
  /** address of the folder; add an encoded file name */
  folder: string
  video: string
  micAudio: string | null
  systemAudio: string | null
  webcam: string | null
}

/** Everything the editor needs: metadata plus playable media URLs. */
export interface RecordingLoad {
  meta: RecordingMeta
  media: RecordingMedia
  /** silences an export would cut, whether or not cutting is switched on */
  cuts: CutRange[]
  /** size of the speech model that captions would download first; 0 = nothing to download */
  captionsDownloadBytes: number
  /** an AI program has edited it before */
  aiWasHere: boolean
}

export interface CaptionProgress {
  step: 'download' | 'listen'
  fraction: number
}

export const COUNTDOWNS = [0, 3, 5] as const

/** Choices that stay from one start of the app to the next. */
export interface PresenterSettings {
  size: number
  swap: boolean
  materials: boolean
  mirror: boolean
}

export const DEFAULT_PRESENTER: PresenterSettings = { size: 20, swap: false, materials: true, mirror: false }

export interface AppSettings {
  presenter?: PresenterSettings
  countdown: (typeof COUNTDOWNS)[number]
  /** zoom in where the user clicks */
  autoZoom: boolean
  /** change between face and screen while the camera is on */
  autoViews: boolean
  /** how the camera moves in new recordings */
  motion: MotionSettings
  styles: SavedStyle[]
  /** what the user likes in every video; AI programs keep to it, and may note more of it */
  preferences: Preference[]
  /** what is spoken in recordings, such as 'en'; null = find out from the sound */
  language: string | null
  /** AI makes a first cut of every new recording */
  editNew: boolean
  /** which installed AI program edits videos inside the editor; null = automatic */
  assistant?: AssistantId | null
  /** the style new recordings begin with; null = Zoomies' own look */
  usualStyle: string | null
  /** show what is filmed on another screen while recording */
  liveView: boolean
  exportsFolder: string
  mic: boolean
  systemAudio: boolean
  webcam: boolean
  micId: string | null
  webcamId: string | null
  sourceId: string | null
  /** only this part of the chosen screen is recorded, as parts (0..1) of it; null = all of it */
  part?: Rect | null
  /** another place to look for updates; only in the settings file, never shown */
  updateSource: string | null
  /** check on launch and install staged updates when Zoomies closes */
  autoUpdate: boolean
}

/** What the user has in front of them in the editor, so that an AI program knows what "this" is. Seconds of the recording. */
export interface EditorFocus {
  dir: string
  /** the playhead */
  at: number
  playing: boolean
  selected: (TimeRange & { kind: 'zoom' | 'overlay' | 'hidden' | 'text' | 'mark'; id: string }) | (TimeRange & { kind: 'part' | 'cut' | 'faster' }) | (TimeRange & { kind: 'view'; view: SceneView }) | null
}

/** What the floating recorder bar shows. */
export interface HudState {
  startedAtMs: number
  /** total length of the pauses so far */
  pausedMs: number
  /** set while paused */
  pausedSinceMs: number | null
  mic: boolean
  finishing: boolean
  /** zoomed in, by hand or by itself: the button leads out */
  zoomed: boolean
  /** there is no screen in the recording, so there is nothing to zoom into */
  cameraOnly?: boolean
  /** only with a webcam: the view that was chosen, null = Zoomies decides */
  view?: SceneView | null
  /** only with a list of topics: the one it is about now */
  topic?: {
    number: number
    count: number
    now: Topic
    next: string | null
    /** titles of all topics in order, for jumping directly */
    all: string[]
    /** 0-based indices of topics already visited during this recording */
    visited: number[]
    /** recording seconds when the current topic was entered */
    sinceSec: number
  }
  /** Checked note indices on the current topic, shared by both displays. */
  checkedPoints?: number[]
  /** how often the mistake key was pressed */
  mistakes?: number
}

export type HudAction = 'stop' | 'pause' | 'restart' | 'discard' | 'zoom' | 'mistake' | TopicKey | SceneView

/** What the live view on another screen shows. */
/**
 * A picture of the running screen (NV12), or why there are none: the source is
 * `gone` (closed, minimized), or this computer cannot do it this way.
 */
export type LivePicture = { width: number; height: number; data: Uint8Array } | 'gone' | 'unavailable'

export interface PicturesApi {
  /** Pictures of a source, or of what is being recorded (null), until `stop` or a reason why not. */
  watch(id: string | null, cb: (p: LivePicture) => void): void
  stop(): void
}

export interface LiveWebcam {
  /** device id from the main window; null = system default */
  id: string | null
  /** device label, for matching the same physical camera in live-view's own session */
  label?: string
  /** true once the recorder has opened the camera, so the live view shares it without racing */
  ready: boolean
}

export interface LiveState {
  presenter?: PresenterSettings
  /** null until the recording has begun */
  hud: HudState | null
  autoZoom: boolean
  held: HeldZoom | null
  /** how often the user went back to the whole picture by hand, also from an automatic zoom */
  outs: number
  speed: ZoomSpeed
  /** present when the recording includes a webcam */
  webcam?: LiveWebcam
}

/** Keys that work in every program while recording or live. */
export const ZOOM_KEYS = { toggle: 'Ctrl+Alt+Z', closer: 'Ctrl+Alt+Up', wider: 'Ctrl+Alt+Down', stay: 'Ctrl+Alt+X' } as const
export type ZoomKey = keyof typeof ZOOM_KEYS
export const ZOOM_SHORTCUT = ZOOM_KEYS.toggle
/** While recording or live with a webcam: one step towards the face, or towards the screen. */
export const VIEW_KEYS = { face: 'Ctrl+Alt+Left', screen: 'Ctrl+Alt+Right' } as const
export type ViewKey = keyof typeof VIEW_KEYS
/** While recording with a list of topics. */
export const TOPIC_KEYS = { next: 'Ctrl+Alt+N', back: 'Ctrl+Alt+B' } as const
export type TopicKey = keyof typeof TOPIC_KEYS
/** While recording: what was said last goes out of the video, and is said again. */
export const MISTAKE_KEYS = { mistake: 'Ctrl+Alt+M' } as const
/** held: the mouse directs the zoom */
export const AIM_KEYS = 'Ctrl+Alt'

/** What the user does while Ctrl and Alt are held; places as parts (0..1) of the filmed area. */
export type AimAction =
  | { kind: 'click'; x: number; y: number }
  | { kind: 'wheel'; steps: number; x: number; y: number }
  /** drawn with the mouse; null = the whole picture */
  | { kind: 'area'; zoom: HeldZoom | null }

/** The window that OBS captures, as the main window shows it. */
export interface StreamStatus {
  phase: 'off' | 'starting' | 'on'
  /** pictures per second the window can show */
  fps?: number
  /** the window is on the screen it shows, so it has to stay behind other windows */
  sameScreen?: boolean
  /** only with a camera: the view that was chosen; null = none yet, which shows the screen */
  view?: SceneView | null
  /** the camera is switched on, but could not be opened */
  noCamera?: boolean
  /** why it stopped, when it was not the user */
  error?: string
}

export interface StreamLook {
  autoZoom: boolean
  motion: MotionSettings
  /** device id, or 'default'; null = no camera */
  webcam: string | null
}

/** To the window for OBS. `now` is the sender's clock, to line the two clocks up. */
export type StreamMessage =
  | { type: 'init'; now: number; screen: ScreenSize; picture: ScreenSize; look: StreamLook }
  | { type: 'packet'; now: number; t: number; packet: FlvPacket }
  | { type: 'input'; now: number; event: StreamInput }
  /** who fills the picture from moment t on */
  | { type: 'view'; now: number; t: number; view: SceneView }
  /** release GPU/decoder resources cleanly before the window closes */
  | { type: 'close'; now: number }

/** API of the window for OBS. */
export interface StreamWindowApi {
  onMessage(cb: (m: StreamMessage) => void): void
  ready(): void
  closed(): void
  fps(value: number): void
  /** it goes on without */
  noCamera(): void
  failed(message: string): void
}

/** Typed API exposed by the preload bridge to the main window. */
export interface ZoomiesApi {
  version: string
  platform: string
  /** `pictures`: with a small picture and an icon of each, which takes much longer */
  listSources(pictures: boolean): Promise<CaptureSource[]>
  /** current picture of a source as JPEG; null when it is gone */
  pictures: PicturesApi
  /** a single picture, where `pictures` are unavailable */
  sourcePicture(id: string): Promise<Uint8Array | null>
  /** native WASAPI microphone peak meter on Windows (avoids spawning Chromium's 56 MB video_capture process) */
  micMeter?: { start(): Promise<boolean>; stop(): void; onLevel(cb: (level: number) => void): () => void }
  /** a recording will probably begin in a moment */
  recordSoon(): void
  /** begins the countdown; everything after that is reported through onRecorder */
  startRecording(settings: Omit<CaptureSettings, 'outDir'>): Promise<void>
  /** `viaButton`: the user came back to the app to stop, which is cut off the end */
  stopRecording(viaButton: boolean): Promise<void>
  onRecorder(cb: (action: UiAction) => void): void

  /** open the window for OBS; `webcam`: device id or 'default', null = without */
  startStream(source: CaptureSource, webcam: string | null): Promise<void>
  stopStream(): Promise<void>
  /** who fills the picture from now on; the chosen one again = nothing chosen */
  streamView(view: SceneView): Promise<void>
  streamStatus(): Promise<StreamStatus>
  onStream(cb: (s: StreamStatus) => void): void

  listRecordings(): Promise<LibraryItem[]>
  listRecoverable(): Promise<RecordingInfo[]>
  /** rebuild a recording that was interrupted by a crash */
  recover(dir: string): Promise<void>
  rename(dir: string, title: string): Promise<void>
  /** move a recording to the recycle bin */
  trash(dir: string): Promise<void>
  openRecordingFolder(dir: string): Promise<void>
  savePoster(dir: string, jpeg: Uint8Array, videoSec: number): Promise<void>
  /** let the user choose a video from somewhere else and make a recording out of it; returns its folder, null = nothing chosen or stopped */
  importVideo(): Promise<string | null>
  /** 0..1 */
  onImportProgress(cb: (part: number) => void): void
  stopImport(): Promise<void>

  loadRecording(dir: string): Promise<RecordingLoad>
  /** the microphone without noise and evenly loud; null = as recorded. Takes a while the first time. */
  voice(dir: string, wish: VoiceWish): Promise<{ url: string; cleaned: boolean } | null>
  closeRecording(): Promise<void>
  /** the preview was started or stopped; on a busy computer it goes first while it plays */
  previewPlaying(on: boolean): void
  /** another program changed the edits of the open recording; null = it left something unreadable */
  onProjectChanged(cb: (c: { dir: string; project: ProjectFile | null; note?: string }) => void): void
  /** where the playhead is and what is chosen */
  editorFocus(focus: EditorFocus): void
  /** an AI program wants the user to see this recording, or this moment of it */
  onShowRecording(cb: (show: { dir: string; at?: number }) => void): void
  /** something an AI program does that is not an edit; `file`: the video it made */
  onAgentNote(cb: (n: { message: string; file?: string }) => void): void
  /** put a guide into the recording's folder, and a request for an AI program into the clipboard */
  askAi(dir: string): Promise<void>
  /** an AI program changed what the user likes */
  onSettings(cb: (s: AppSettings) => void): void
  /** a supported AI program (Claude Code or Antigravity) is on this computer, so wishes can be typed into the editor */
  hasAssistant(): Promise<boolean>
  /** which supported AI programs are installed on this computer */
  assistants(): Promise<AssistantId[]>
  /** carry out a wish with the user's chosen AI program; resolves with its answer */
  askAssistant(dir: string, wish: string): Promise<string>
  stopAssistant(): Promise<void>
  /** what it is doing now, in a few words */
  onAssistant(cb: (n: { dir: string; doing: string }) => void): void
  /** make Zoomies' tools known to Claude Code */
  connectClaude(): Promise<void>
  /** make Zoomies' tools known to Antigravity */
  connectAgy(): Promise<void>
  /** the same for other programs: their setup, into the clipboard */
  copyAgentSetup(): Promise<void>
  saveProject(dir: string, project: ProjectFile): Promise<ProjectFile>
  /** when the user only waited, and that is still in the video at its own speed */
  findWaits(dir: string): Promise<TimeRange[]>
  /** a vertical recording of its own out of these parts; returns its folder */
  makeShort(dir: string, parts: TimeRange[], title: string): Promise<string>
  /** the whole recording once more with the same edits; returns its folder */
  makeVersion(dir: string, title: string): Promise<string>
  /** save this moment of the finished video next to the finished videos; returns the path of the picture */
  savePicture(dir: string, at: number): Promise<string>
  /** let the user choose a background picture; returns its file name in the recording folder */
  pickBackground(dir: string): Promise<string | null>
  /** let the user choose a picture or video for the top; it is copied into the recording folder */
  pickOverlay(dir: string): Promise<AdoptedOverlay | null>
  /** keep the look of this recording under a name */
  saveStyle(dir: string, name: string): Promise<AppSettings>
  /** what a saved style changes in this recording */
  styleFor(dir: string, name: string): Promise<StyleParts>
  removeStyle(name: string): Promise<AppSettings>
  /** new recordings begin with it; null = with Zoomies' own look */
  setUsualStyle(name: string | null): Promise<AppSettings>
  /** transcribe the recording's audio into captions (local engine only) */
  /** in the language of the settings */
  transcribeCaptions(dir: string): Promise<ProjectFile>
  onCaptionProgress(cb: (p: CaptionProgress) => void): void

  exportVideo(dir: string, options: ExportOptions): Promise<ExportResult>
  /** the export window is open: get ready, so that the export starts at once */
  prepareExport(dir: string, options: ExportOptions): Promise<void>
  cancelExport(): Promise<void>
  revealInFolder(path: string): Promise<void>
  playFile(path: string): Promise<void>
  copyText(text: string): Promise<void>
  /** a web page, in the browser */
  openLink(url: string): Promise<void>
  /** save a recorded voiceover into a recording folder; returns its file name */
  saveNarration(dir: string, bytes: Uint8Array): Promise<string>
  /** read a saved voiceover take belonging to a planned video */
  planTake(id: string): Promise<Uint8Array>
  /** save or remove a voiceover take for a plan; `id` null creates a new plan for it */
  setPlanTake(id: string | null, bytes: Uint8Array | null, title?: string): Promise<PlanList>
  /** the videos the user may make */
  plans(): Promise<PlanList>
  changePlans(ask: PlanChange): Promise<PlanList>
  /** they were changed, here, by an AI program or because one was filmed */
  onPlans(cb: (list: PlanList) => void): void
  /** what to talk about when no planned video is next, as text */
  topics(): Promise<string>
  saveTopics(text: string): Promise<void>
  /** it was changed, here or by an AI program */
  onTopics(cb: (text: string) => void): void
  /** hand a finished video to whatever the user drags it onto */
  dragFile(path: string): void
  onExportProgress(cb: (p: ExportProgress) => void): void

  getSettings(): Promise<AppSettings>
  saveSettings(change: Partial<AppSettings>): Promise<AppSettings>
  pickExportsFolder(): Promise<AppSettings>

  getUpdateStatus(): Promise<UpdateStatus>
  checkForUpdates(): Promise<UpdateStatus>
  installUpdate(): Promise<void>
  onUpdateStatus(cb: (s: UpdateStatus) => void): void
}

/** API of the live view. */
export interface LiveViewApi {
  pictures: PicturesApi
  onState(cb: (s: LiveState) => void): void
  /** what the user does in the filmed area */
  onInput(cb: (e: LiveInput) => void): void
  /** zoom in there until told otherwise; null = back to the whole picture */
  hold(zoom: HeldZoom | null): void
  /** closer (positive) or wider, around a place */
  zoomBy(steps: number, x: number, y: number): void
  /** exactly this close, wherever the camera is or the pointer was; 1 = back to the whole picture */
  level(zoom: number): void
  /** a zoom goes after the pointer, or stays where it is */
  follow(on: boolean): void
  setAutoZoom(on: boolean): void
  setSpeed(speed: ZoomSpeed): void
  /** who fills the picture from now on; the chosen one again = Zoomies decides */
  setView(view: SceneView): void
  hover(inside: boolean): void
  close(): void
  togglePoint(topic: number, index: number): void
  pause(): void
  showHudTopics(show: boolean): void
  configure(settings: PresenterSettings): void
  /** step to the next or previous topic */
  topicStep(key: TopicKey): void
  /** jump directly to a topic by 0-based index */
  topicJump(index: number): void
  /** open a link from the current topic in the browser */
  topicLink(url: string): void
  /** copy a snippet from the current topic to the clipboard */
  topicCopy(text: string): void
}

/** API of the see-through window for aiming a zoom. */
export interface AimApi {
  onState(cb: (s: LiveState) => void): void
  onInput(cb: (e: LiveInput) => void): void
  /** the keys were pressed, with what the camera shows at that moment, or let go (null) */
  onShown(cb: (at: CameraState | null) => void): void
  act(action: AimAction): void
}

/** API of the two small windows shown while recording. */
export interface OverlayApi {
  togglePoint(topic: number, index: number): void
  onHud(cb: (s: HudState) => void): void
  onLevel(cb: (value: number) => void): void
  onCount(cb: (n: number) => void): void
  act(action: HudAction): void
  /** the pointer came onto or left the bar */
  hover(inside: boolean): void
  /** the card with the topic needs this much room above the bar */
  room(height: number): void
  /** open a link from the notes in the browser */
  link(url: string): void
  /** copy a snippet from the current topic to the clipboard */
  copy(text: string): void
  /** jump directly to a topic by 0-based index */
  jump(index: number): void
}
