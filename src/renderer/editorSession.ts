import { computed, signal } from '@preact/signals'
import { withNewCaptions } from '../shared/captions/captions'
import { addCut, effectiveCuts, effectiveTimeline, restoreRange, trimOf } from '../shared/edit/cuts'
import { record, redo, startHistory, undo } from '../shared/edit/history'
import { rateFor, setSpeed } from '../shared/edit/speeds'
import { clock } from '../shared/edit/timeAxis'
import { MIN_VIEW_SEC, setView } from '../shared/edit/views'
import { retext } from '../shared/ai/apply'
import { partsSaid, replaceWords } from '../shared/ai/said'
import { STOPPED } from '../shared/ai/assistant'
import { NEXT_ROUND } from '../shared/ai/standard'
import { summaryOf, withStep, type Step, type WishSummary } from '../shared/ai/summary'
import type { CaptionProgress, EditorFocus, RecordingLoad } from '../shared/ipc'
import { editZoom, freeSpan, MIN_ZOOM_SEC, removeZoom, zoomBlocks, type ZoomBlock } from '../shared/planner/projectEdits'
import { recordedViews, type ViewStretch } from '../shared/planner/viewPlanner'
import { timelineKeyOf } from '../shared/render/scenePlan'
import type { RecordingMeta } from '../shared/recording/io'
import { sameProject, sanitizeProject } from '../shared/recording/project'
import { applyStyle } from '../shared/recording/styles'
import { setVolume, type SoundTrack } from '../shared/edit/volumes'
import { TEXT_AT, type CaptionSegment, type Chapter, type HiddenArea, type Mark, type MarkKind, type Overlay, type ProjectFile, type Rect, type SceneView, type TextOnTop, type TimeRange, type VideoComment } from '../shared/recording/types'
import type { PlayerTime, PreviewPlayer, VoiceState } from './player'
import { api, currentAssistantName, dateOf, failed, messageOf, showRecording, toast } from './store'

export type Selection =
  | { kind: 'zoom'; id: string }
  /** marked by dragging over the timeline */
  | { kind: 'range'; range: TimeRange }
  | { kind: 'cut'; range: TimeRange }
  /** the stretch with one view around this moment */
  | { kind: 'view'; at: number }
  | { kind: 'overlay'; id: string }
  /** a place of the screen that nobody may read */
  | { kind: 'hidden'; id: string }
  /** words on top of the video */
  | { kind: 'text'; id: string }
  /** what points at a place of the screen */
  | { kind: 'mark'; id: string }
  /** the stretch that goes by faster around this moment */
  | { kind: 'speed'; at: number }
  | null

export const PANELS = ['ask', 'cuts', 'zoom', 'camera', 'cursor', 'look', 'captions', 'chapters', 'audio', 'text', 'top', 'hide'] as const
export type Panel = (typeof PANELS)[number]

/** A wish that was typed into the editor, and what became of it. */
export interface Asked {
  wish: string
  /** for a ready-made one: what its button said */
  name?: string
  state: 'working' | 'done' | 'failed'
  /** while it works */
  doing: string
  answer: string
  /** its edits, without what the user did in between */
  did: Step[]
  /** the same in words; absent = nothing was changed */
  summary?: WishSummary
  /** all of it was undone */
  takenBack?: boolean
}

const SAVE_AFTER_MS = 400
const NEW_ZOOM_SEC = 2.5
const NEW_ZOOM_SCALE = 1.8
/** a new picture on top stays this long */
const PICTURE_SEC = 4
/** a new text or mark, too */
const NEW_TEXT_SEC = 4
const NEW_MARK_SEC = 3
/** what is marked at first when a cut is begun without a marked part */
const NEW_CUT_SEC = 2

/** One recording being edited: the project with undo, what is selected, and the player. */
export class EditorSession {
  private readonly history
  readonly meta: RecordingMeta
  readonly duration: number

  readonly player = signal<PreviewPlayer | null>(null)
  readonly time
  readonly playing = signal(false)
  readonly voice = signal<VoiceState>('making')
  readonly peaks = signal<{ mic?: Float32Array; system?: Float32Array; perSec: number }>({ perSec: 1 })
  readonly selection = signal<Selection>(null)
  openVoiceover = false
  readonly panel = signal<Panel>('look')
  readonly captioning = signal<CaptionProgress | null>(null)
  readonly modelBytes
  readonly project
  readonly canUndo
  readonly canRedo
  readonly title
  readonly cuts
  readonly trim
  readonly finishedDuration
  /** the recording with the current edits; what the planners take */
  readonly current
  readonly zooms
  readonly selectedZoom
  /** who fills the picture when, in recorded time; null without a camera */
  readonly views
  readonly selectedView
  readonly selectedOverlay
  readonly selectedHidden
  readonly selectedText
  readonly selectedMark
  readonly selectedSpeed
  /** the next drag in the preview draws a place to hide, or one to point at */
  readonly toDraw = signal<'hide' | MarkKind | null>(null)
  /** leaving the panel ends it */
  readonly drawing = computed(() => (this.panel.value === (this.toDraw.value === 'hide' ? 'hide' : 'text') ? this.toDraw.value : null))
  readonly looking = signal<'waits' | 'short' | 'picture' | null>(null)
  /** the finished video against the recording; null = nothing is cut */
  readonly timeline
  /** the chapter that was just added, by its time: its title is waiting to be typed */
  readonly newChapter = signal<number | null>(null)

  /** where the comment belongs that is being written; null = none is */
  readonly commenting = signal<Pick<VideoComment, 'start' | 'end'> | null>(null)
  readonly openComments = computed(() => (this.project.value.comments ?? []).filter((c) => !c.answer))
  /** an AI program has edited this video, so there can be a next round */
  readonly aiWasHere

  /** wishes to Claude since the recording was opened */
  readonly asked = signal<Asked[]>([])
  /** what is being typed; it stays when another panel is looked at */
  readonly wish = signal('')
  readonly asking = computed(() => this.asked.value.at(-1)?.state === 'working')
  /** the last wish changed something, and nobody has changed anything since */
  readonly canTakeBack
  /** names the undo step that all changes of one wish share */
  private wishKey: string | null = null
  /** more than one when the user edited in between: then one press cannot take all of it back */
  private wishSteps = 0

  private saveTimer: number | null = null
  private saving: Promise<void> = Promise.resolve()
  /** shown beside the name, because there is no button for saving */
  readonly saved = signal<'yes' | 'soon' | 'failed'>('yes')
  private unsaved = false

  constructor(readonly dir: string, readonly load: RecordingLoad) {
    this.meta = load.meta
    this.duration = load.meta.manifest.durationSec
    this.history = signal(startHistory(load.meta.project))
    this.modelBytes = signal(load.captionsDownloadBytes)
    this.time = signal<PlayerTime>({ t: 0, duration: this.duration, moment: 0 })
    this.aiWasHere = signal(load.aiWasHere)
    this.project = computed(() => this.history.value.present)
    this.canUndo = computed(() => this.history.value.past.length > 0)
    this.canRedo = computed(() => this.history.value.future.length > 0)
    this.canTakeBack = computed(() => {
      const { key, past, present } = this.history.value
      return !this.asking.value && this.wishSteps === 1 && key !== null && key === this.wishKey && !sameProject(past.at(-1), present)
    })
    this.title = computed(() => this.project.value.title ?? dateOf(this.meta.manifest.createdAt))
    this.cuts = computed(() => effectiveCuts(load.cuts, this.project.value, this.duration))
    this.trim = computed(() => trimOf(this.project.value, this.duration))
    this.finishedDuration = computed(() => effectiveTimeline(load.cuts, this.project.value, this.duration)?.durationNew ?? this.duration)
    this.current = computed<RecordingMeta>(() => ({ ...this.meta, project: this.project.value }))
    let lastZoomKey = ''
    let lastZoomsRef: unknown = null
    let lastZoomsStr = '[]'
    let lastZooms: ZoomBlock[] = []
    this.zooms = computed(() => {
      const p = this.project.value
      const motion = p.motion ? `${p.motion.speed ?? ''}:${p.motion.leadSec ?? ''}:${p.motion.staySec ?? ''}` : ''
      if (p.zooms !== lastZoomsRef) {
        lastZoomsRef = p.zooms
        lastZoomsStr = p.zooms.length > 0 ? JSON.stringify(p.zooms) : '[]'
      }
      const key = `${p.autoZoom !== false}|${p.zoomStrength ?? 1}|${motion}|${lastZoomsStr}`
      if (key !== lastZoomKey) {
        lastZoomKey = key
        lastZooms = zoomBlocks(this.current.value)
      }
      return lastZooms
    })
    this.selectedZoom = computed(() => {
      const s = this.selection.value
      return s?.kind === 'zoom' ? (this.zooms.value.find((z) => z.id === s.id && !z.disabled) ?? null) : null
    })
    this.timeline = computed(() => effectiveTimeline(load.cuts, this.project.value, this.duration))
    this.selectedOverlay = computed(() => {
      const s = this.selection.value
      return s?.kind === 'overlay' ? (this.project.value.overlays?.find((o) => o.id === s.id) ?? null) : null
    })
    this.selectedHidden = computed(() => {
      const s = this.selection.value
      return s?.kind === 'hidden' ? (this.project.value.hidden?.find((h) => h.id === s.id) ?? null) : null
    })
    this.selectedText = computed(() => {
      const s = this.selection.value
      return s?.kind === 'text' ? (this.project.value.texts?.find((t) => t.id === s.id) ?? null) : null
    })
    this.selectedMark = computed(() => {
      const s = this.selection.value
      return s?.kind === 'mark' ? (this.project.value.marks?.find((m) => m.id === s.id) ?? null) : null
    })
    this.selectedSpeed = computed(() => {
      const s = this.selection.value
      return s?.kind === 'speed' ? (this.project.value.speeds?.find((x) => s.at >= x.start && s.at < x.end) ?? null) : null
    })
    let lastViewsKey = ''
    let lastViewsTl: unknown = undefined
    let lastViewsTlKey = ''
    let lastViewsRef: unknown = null
    let lastViewsStr = '[]'
    let lastViewsZoomsRef: unknown = null
    let lastViewsZoomsStr = '[]'
    let lastViews: ViewStretch[] | null = null
    this.views = computed<ViewStretch[] | null>(() => {
      const p = this.project.value
      if (!load.media.webcam || p.webcamBubble?.enabled === false || this.meta.manifest.cameraOnly) {
        lastViewsKey = ''
        return (lastViews = null)
      }
      const tl = this.timeline.value
      if (tl !== lastViewsTl) {
        lastViewsTl = tl
        lastViewsTlKey = timelineKeyOf(tl)
      }
      if (p.views !== lastViewsRef) {
        lastViewsRef = p.views
        lastViewsStr = p.views && p.views.length > 0 ? JSON.stringify(p.views) : '[]'
      }
      if (p.zooms !== lastViewsZoomsRef) {
        lastViewsZoomsRef = p.zooms
        lastViewsZoomsStr = p.zooms.length > 0 ? JSON.stringify(p.zooms) : '[]'
      }
      const key = `${lastViewsTlKey}|${p.autoViews === true}|${lastViewsStr}|${lastViewsZoomsStr}`
      if (key !== lastViewsKey) {
        lastViewsKey = key
        lastViews = recordedViews(this.current.value, tl)
      }
      return lastViews
    })
    this.selectedView = computed(() => {
      const s = this.selection.value
      return s?.kind === 'view' ? this.viewAt(s.at) : null
    })
  }

  /** what the user has in front of them, for an AI program */
  focus(): EditorFocus {
    const s = this.selection.value
    const zoom = this.selectedZoom.value
    const view = this.selectedView.value
    const top = this.selectedOverlay.value
    const hidden = this.selectedHidden.value
    const fast = this.selectedSpeed.value
    const text = this.selectedText.value
    const mark = this.selectedMark.value
    return {
      dir: this.dir, at: this.time.value.moment, playing: this.playing.value,
      selected:
        s?.kind === 'range' ? { kind: 'part', ...s.range }
        : s?.kind === 'cut' ? { kind: 'cut', ...s.range }
        : zoom ? { kind: 'zoom', id: zoom.id, start: zoom.startSec, end: zoom.endSec }
        : view ? { kind: 'view', start: view.start, end: view.end, view: view.view }
        : top ? { kind: 'overlay', id: top.id, start: top.start, end: top.end }
        : hidden ? { kind: 'hidden', id: hidden.id, start: hidden.start, end: hidden.end }
        : text ? { kind: 'text', id: text.id, start: text.start, end: text.end }
        : mark ? { kind: 'mark', id: mark.id, start: mark.start, end: mark.end }
        : fast ? { kind: 'faster', start: fast.start, end: fast.end }
        : null
    }
  }

  // ---------- editing ----------

  /** `key`: changes with the same key in quick succession are one undo step */
  edit(change: (p: ProjectFile) => ProjectFile, key: string | null = null): void {
    const prev = this.project.value
    const next = sanitizeProject(change(prev), prev)
    if (sameProject(next, prev)) return
    this.history.value = record(this.history.value, next, key, Date.now())
    this.changed()
  }
  /** Another program changed project.json: one step that can be undone like any other. */
  takeOver(project: ProjectFile): boolean {
    if (sameProject(project, this.project.value)) return false
    if (this.asking.value) {
      if (this.history.value.key !== this.wishKey) this.wishSteps++
      const did = withStep(this.asked.value.at(-1)!.did, this.project.value, project)
      this.settle({ did, summary: summaryOf(this.meta, this.load.cuts, did) })
    }
    // everything one wish changes is one step, however long it takes; an edit of the user's in between begins a new one
    this.history.value = record(this.history.value, project, this.asking.value ? this.wishKey : null, Date.now(), Infinity)
    this.aiWasHere.value = true
    // what was selected may be gone or somewhere else now
    this.selection.value = null
    this.player.value?.setProject(project)
    return true
  }
  /** Let the user's own AI program carry out a wish. Its changes arrive like those of any other program. */
  async ask(wish: string, name?: string): Promise<void> {
    if (this.asking.value) return
    this.wishKey = `wish-${Date.now()}`
    this.wishSteps = 0
    this.asked.value = [...this.asked.value, { wish, ...(name ? { name } : {}), state: 'working', doing: `Starting ${currentAssistantName.value}`, answer: '', did: [] }]
    await this.flush() // it reads what is on the disk
    api.editorFocus(this.focus())
    try {
      const answer = await api.askAssistant(this.dir, wish)
      this.settle({ state: 'done', answer })
    } catch (e) {
      const why = messageOf(e)
      this.settle({ state: why === STOPPED ? 'done' : 'failed', answer: why })
    }
  }
  /** Something new about the last wish. */
  private settle(change: Partial<Asked>): void {
    this.asked.value = this.asked.value.map((a, i, all) => (i === all.length - 1 ? { ...a, ...change } : a))
  }
  /** Another round of improvement, with the open comments and what was changed by hand. */
  nextRound(): Promise<void> {
    const n = this.openComments.value.length
    return this.ask(NEXT_ROUND.wish, n > 0 ? `${NEXT_ROUND.name}, with ${n === 1 ? 'one comment' : `${n} comments`}` : NEXT_ROUND.name)
  }
  nowDoing(doing: string): void {
    if (this.asking.value) this.settle({ doing })
  }

  /** Get everything ready for an AI program and copy the request for it. */
  async copyRequest(): Promise<void> {
    await this.flush()
    try {
      await api.askAi(this.dir)
      toast('info', 'Copied. Paste it into your AI program and say what you want changed.')
    } catch (e) {
      failed('Could not prepare the recording.')(e)
    }
  }
  undo(): void {
    if (!this.canUndo.value) return
    const from = this.project.value
    this.history.value = undo(this.history.value)
    this.stepped(this.project.value, from, true)
    this.changed()
  }
  redo(): void {
    if (!this.canRedo.value) return
    const from = this.project.value
    this.history.value = redo(this.history.value)
    this.stepped(from, this.project.value, false)
    this.changed()
  }

  /** The step between these two was undone or done again; it may have been all of a wish, also of an earlier one. */
  private stepped(before: ProjectFile, after: ProjectFile, takenBack: boolean): void {
    const its = (a: Asked): boolean => a.did.length === 1 && a.did[0]![0] === before && a.did[0]![1] === after
    if (this.asked.value.some(its)) this.asked.value = this.asked.value.map((a) => (its(a) ? { ...a, takenBack } : a))
  }

  private changed(): void {
    this.player.value?.setProject(this.project.value)
    this.unsaved = true
    this.saved.value = 'soon'
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.flush(), SAVE_AFTER_MS)
  }

  /** Bring the edits to disk; one save at a time, the last state always wins. */
  flush(): Promise<void> {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.saving = this.saving.then(async () => {
      if (!this.unsaved) return
      this.unsaved = false
      try {
        await api.saveProject(this.dir, this.project.value)
        if (!this.unsaved) this.saved.value = 'yes'
      } catch (e) {
        this.unsaved = true
        this.saved.value = 'failed'
        failed('Could not save your changes.')(e)
      }
    })
    return this.saving
  }

  async leave(): Promise<void> {
    const player = this.player.value
    player?.pause()
    await this.flush()
    try {
      const picture = await player?.snapshot(960)
      if (picture) await api.savePoster(this.dir, picture, this.time.value.duration)
    } catch (e) {
      console.error('poster:', e) // the old picture stays
    }
    this.player.value = null
    player?.destroy()
    await api.closeRecording().catch(() => undefined)
  }

  // ---------- timeline ----------

  cutOut(range: TimeRange): void {
    this.edit((p) => addCut(p, range))
    this.selection.value = null
  }
  /** The marked part goes. Without one, a part at the playhead is marked first, with ends to pull. */
  beginCut(): void {
    const s = this.selection.value
    if (s?.kind === 'range') return this.cutOut(s.range)
    this.player.value?.pause()
    const start = Math.max(0, Math.min(this.time.value.moment, this.duration - NEW_CUT_SEC))
    this.selection.value = { kind: 'range', range: { start, end: Math.min(this.duration, start + NEW_CUT_SEC) } }
    this.panel.value = 'cuts'
  }
  bringBack(range: TimeRange): void {
    this.edit((p) => restoreRange(p, this.load.cuts, range))
    this.selection.value = null
  }
  setTrim(range: TimeRange): void {
    const whole = range.start <= 0.02 && range.end >= this.duration - 0.02
    this.edit((p) => {
      const { trim: _, ...rest } = p
      return whole ? rest : { ...rest, trim: range }
    }, 'trim')
  }

  // ---------- faster ----------

  /** `rate`: null = as it was recorded */
  setSpeed(range: TimeRange, rate: number | null, key: string | null = null): void {
    this.edit((p) => setSpeed(p, range, rate), key)
    this.selection.value = rate === null ? null : { kind: 'speed', at: (range.start + range.end) / 2 }
  }
  selectSpeed(at: number): void {
    this.selection.value = { kind: 'speed', at }
    this.panel.value = 'cuts'
  }
  /** Everything where the user only waited goes by faster: one step to undo. */
  async speedUpWaits(): Promise<void> {
    if (this.looking.value) return
    this.looking.value = 'waits'
    try {
      await this.flush() // what is cut already does not count
      const waits = await api.findWaits(this.dir)
      if (waits.length === 0) return toast('info', 'No waiting found: somebody speaks, clicks or types all the time.')
      const before = this.finishedDuration.value
      this.edit((p) => waits.reduce((q, w) => setSpeed(q, w, rateFor(w.end - w.start)), p))
      this.selection.value = null
      toast('info', `${waits.length === 1 ? 'One wait goes' : `${waits.length} waits go`} by faster now. The video is ${clock(before - this.finishedDuration.value)} shorter.`)
    } catch (e) {
      failed('Could not look for waiting.')(e)
    } finally {
      this.looking.value = null
    }
  }

  // ---------- hidden places ----------

  /** Hide a place for the marked part, or without one in the whole recording: forgetting to end it is safe, the other way is not. */
  addHidden(at: Rect): void {
    const s = this.selection.value
    const during = s?.kind === 'range' ? s.range : { start: 0, end: this.duration }
    const id = `own-${Date.now().toString(36)}`
    this.edit((p) => ({ ...p, hidden: [...(p.hidden ?? []), { id, ...during, ...at }] }))
    this.toDraw.value = null
    this.selectHidden(id)
  }
  changeHidden(h: HiddenArea, change: Partial<HiddenArea>, key: string | null = null): void {
    this.edit((p) => ({ ...p, hidden: p.hidden?.map((x) => (x.id === h.id ? { ...x, ...change } : x)) }), key && `${key}:${h.id}`)
  }
  deleteHidden(h: HiddenArea): void {
    this.edit((p) => ({ ...p, hidden: p.hidden?.filter((x) => x.id !== h.id) }))
    this.selection.value = null
  }
  selectHidden(id: string): void {
    this.selection.value = { kind: 'hidden', id }
    this.panel.value = 'hide'
    const h = this.selectedHidden.value
    const { moment } = this.time.value
    if (h && !this.playing.value && (moment < h.start || moment > h.end)) this.player.value?.seekMoment((h.start + h.end) / 2)
  }
  beginHiding(): void {
    this.player.value?.pause()
    this.panel.value = 'hide'
    if (this.selection.value?.kind === 'hidden') this.selection.value = null
    this.toDraw.value = 'hide'
  }

  // ---------- texts and marks ----------

  /** The marked part, or a while from the playhead on. */
  private partFor(sec: number): TimeRange {
    const s = this.selection.value
    if (s?.kind === 'range') return s.range
    const start = Math.max(0, Math.min(this.time.value.moment, this.duration - 1))
    return { start, end: Math.min(this.duration, start + sec) }
  }
  addText(): void {
    this.player.value?.pause()
    const id = `own-${Date.now().toString(36)}`
    const during = this.partFor(NEW_TEXT_SEC)
    this.edit((p) => ({ ...p, texts: [...(p.texts ?? []), { id, ...during, text: 'Your text', look: 'label', ...TEXT_AT }] }))
    this.selectText(id)
  }
  changeText(t: TextOnTop, change: Partial<TextOnTop>, key: string | null = null): void {
    this.edit((p) => ({ ...p, texts: p.texts?.map((x) => (x.id === t.id ? { ...x, ...change } : x)) }), key && `${key}:${t.id}`)
  }
  deleteText(t: TextOnTop): void {
    this.edit((p) => ({ ...p, texts: p.texts?.filter((x) => x.id !== t.id) }))
    this.selection.value = null
  }
  selectText(id: string): void {
    this.selection.value = { kind: 'text', id }
    this.panel.value = 'text'
    this.showInside(this.selectedText.value)
  }
  beginMark(kind: MarkKind): void {
    this.player.value?.pause()
    this.panel.value = 'text'
    if (this.selection.value?.kind !== 'range') this.selection.value = null
    this.toDraw.value = kind
  }
  addMark(kind: MarkKind, at: Rect): void {
    const id = `own-${Date.now().toString(36)}`
    const during = this.partFor(NEW_MARK_SEC)
    this.edit((p) => ({ ...p, marks: [...(p.marks ?? []), { id, ...during, kind, ...at }] }))
    this.toDraw.value = null
    this.selectMark(id)
  }
  changeMark(m: Mark, change: Partial<Mark>, key: string | null = null): void {
    this.edit((p) => ({ ...p, marks: p.marks?.map((x) => (x.id === m.id ? { ...x, ...change } : x)) }), key && `${key}:${m.id}`)
  }
  deleteMark(m: Mark): void {
    this.edit((p) => ({ ...p, marks: p.marks?.filter((x) => x.id !== m.id) }))
    this.selection.value = null
  }
  selectMark(id: string): void {
    this.selection.value = { kind: 'mark', id }
    this.panel.value = 'text'
    this.showInside(this.selectedMark.value)
  }
  /** Go to where it is fully there, if the playhead is outside. */
  private showInside(r: TimeRange | null): void {
    const { moment } = this.time.value
    if (r && !this.playing.value && (moment < r.start + 0.3 || moment >= r.end - 0.3)) this.player.value?.seekMoment(Math.min(r.start + 0.5, (r.start + r.end) / 2))
  }

  // ---------- loudness ----------

  /** Louder, quieter or silent for a part only; times the loudness of the whole video. */
  setVolume(range: TimeRange, change: Partial<Record<SoundTrack, number>>, key: string | null = null): void {
    this.edit((p) => setVolume(p, range, change), key && `${key}:${range.start}`)
  }

  // ---------- shorts ----------

  /** A vertical video of its own out of a marked part; this one stays as it is. */
  async makeShort(range: TimeRange): Promise<void> {
    if (this.looking.value) return
    this.looking.value = 'short'
    try {
      await this.flush()
      const dir = await api.makeShort(this.dir, [range], `${this.title.value}, short`)
      toast('info', 'The short is with your recordings. This video stays as it is.', { label: 'Open it', run: () => void showRecording({ dir }) })
    } catch (e) {
      failed('Could not make the short.')(e)
    } finally {
      this.looking.value = null
    }
  }

  /** This moment of the finished video, as a large picture in the folder for videos. */
  async savePicture(): Promise<void> {
    if (this.looking.value) return
    this.looking.value = 'picture'
    this.player.value?.pause()
    try {
      await this.flush()
      const path = await api.savePicture(this.dir, this.time.value.moment)
      toast('info', 'The picture is with your videos.', { label: 'Show in folder', run: () => void api.revealInFolder(path) })
    } catch (e) {
      failed('Could not save the picture.')(e)
    } finally {
      this.looking.value = null
    }
  }

  // ---------- zooms ----------

  changeZoom(block: ZoomBlock, change: Parameters<typeof editZoom>[2], key: string | null = null): void {
    this.edit((p) => editZoom(p, block, change), key && `${key}:${block.id}`)
  }
  deleteZoom(block: ZoomBlock): void {
    this.edit((p) => removeZoom(p, block))
    this.selection.value = null
  }
  /** where a new zoom would go; null when there is no room */
  newZoomAt(t: number): TimeRange | null {
    const free = freeSpan(this.current.value, t)
    if (!free) return null
    const length = Math.min(NEW_ZOOM_SEC, free.end - free.start)
    const start = Math.min(Math.max(free.start, t - length / 3), free.end - length)
    return { start, end: start + length }
  }
  addZoom(t: number): void {
    const range = this.newZoomAt(t)
    if (!range) return
    const id = `own-${Date.now().toString(36)}`
    const center = this.pointerAt((range.start + range.end) / 2)
    this.edit((p) => ({
      ...p,
      zooms: [...p.zooms, { id, startSec: range.start, endSec: range.end, center, scale: NEW_ZOOM_SCALE, added: true }]
    }))
    this.selectZoom(id)
  }
  selectZoom(id: string): void {
    this.selection.value = { kind: 'zoom', id }
    this.panel.value = 'zoom'
    const z = this.zooms.value.find((b) => b.id === id)
    // show it zoomed in, so that every change is visible at once
    if (z && !this.playing.value) {
      const { moment } = this.time.value
      if (moment < z.startSec + MIN_ZOOM_SEC || moment > z.endSec) this.player.value?.seekMoment(Math.min(z.startSec + 1, (z.startSec + z.endSec) / 2))
    }
  }
  /** where the mouse was */
  private pointerAt(t: number): { x: number; y: number } {
    const { screen } = this.meta.manifest
    let at = { x: screen.width / 2, y: screen.height / 2 }
    for (const e of this.meta.events.events) {
      if (e.t > t) break
      if ('x' in e) at = { x: e.x, y: e.y }
    }
    return at
  }

  // ---------- views ----------

  private viewAt(t: number): ViewStretch | null {
    const all = this.views.value ?? []
    return all.find((v) => t >= v.start && t < v.end) ?? all.at(-1) ?? null
  }
  /** Choose a view for a stretch; null leaves it to Zoomies again. */
  changeView(range: TimeRange, view: SceneView | null): void {
    this.edit((p) => setView(p, range, view))
  }
  /** Change the chosen stretch, or everything from the playhead to the next change. */
  chooseView(view: SceneView): void {
    const chosen = this.selectedView.value
    if (chosen) return this.changeView(chosen, view)
    const { moment } = this.time.value
    const now = this.viewAt(moment)
    if (now && now.view !== view) this.changeView({ start: Math.max(now.start, Math.min(moment, now.end - MIN_VIEW_SEC)), end: now.end }, view)
  }
  selectView(at: number): void {
    this.selection.value = { kind: 'view', at }
    this.panel.value = 'camera'
    const v = this.selectedView.value
    const { moment } = this.time.value
    if (v && !this.playing.value && (moment < v.start || moment > v.end)) this.player.value?.seekMoment((v.start + v.end) / 2)
  }

  // ---------- on top ----------

  async addOverlay(): Promise<void> {
    try {
      const made = await api.pickOverlay(this.dir)
      if (!made) return
      const id = `own-${Date.now().toString(36)}`
      const start = Math.max(0, Math.min(this.time.value.moment, this.duration - 1))
      const end = Math.min(this.duration, start + (made.lengthSec ?? PICTURE_SEC))
      this.edit((p) => ({ ...p, overlays: [...(p.overlays ?? []), { id, start, end, ...made }] }))
      this.selectOverlay(id)
    } catch (e) {
      failed('Could not use this file.')(e)
    }
  }
  changeOverlay(o: Overlay, change: Partial<Overlay>, key: string | null = null): void {
    this.edit((p) => ({ ...p, overlays: p.overlays?.map((x) => (x.id === o.id ? { ...x, ...change } : x)) }), key && `${key}:${o.id}`)
  }
  deleteOverlay(o: Overlay): void {
    // its file stays in the folder, so that this can be undone
    this.edit((p) => ({ ...p, overlays: p.overlays?.filter((x) => x.id !== o.id) }))
    this.selection.value = null
  }
  selectOverlay(id: string): void {
    this.selection.value = { kind: 'overlay', id }
    this.panel.value = 'top'
    const o = this.selectedOverlay.value
    const { moment } = this.time.value
    if (o && !this.playing.value && (moment < o.start + 0.2 || moment >= o.end)) this.player.value?.seekMoment(Math.min(o.start + 0.4, (o.start + o.end) / 2))
  }

  // ---------- chapters ----------

  addChapter(): void {
    const at = Math.max(0, this.time.value.moment)
    const all = this.project.value.chapters ?? []
    this.panel.value = 'chapters'
    const there = all.find((c) => Math.abs(c.at - at) < 0.5)
    if (!there) this.edit((p) => ({ ...p, chapters: [...all, { at, title: `Chapter ${all.length + 1}` }] }))
    this.newChapter.value = there?.at ?? at
  }
  changeChapter(c: Chapter, change: Partial<Chapter>): void {
    this.edit((p) => ({ ...p, chapters: p.chapters?.map((x) => (x.at === c.at ? { ...x, ...change } : x)) }))
  }
  deleteChapter(c: Chapter): void {
    this.edit((p) => ({ ...p, chapters: p.chapters?.filter((x) => x.at !== c.at) }))
  }

  // ---------- comments ----------

  /** Begin a comment about what is selected, or about this moment. */
  beginComment(): void {
    this.player.value?.pause()
    const { moment } = this.time.value
    const { selected } = this.focus()
    // what is selected somewhere else is not what the user is looking at now; a marked part and a cut always are
    const meant = selected && (selected.kind === 'part' || selected.kind === 'cut' || (moment >= selected.start - 0.5 && moment <= selected.end + 0.5))
    this.commenting.value = meant ? { start: selected.start, end: selected.end } : { start: Math.max(0, moment) }
    this.panel.value = 'ask'
  }
  private comments(change: (all: VideoComment[]) => VideoComment[]): void {
    this.edit((p) => ({ ...p, comments: change(p.comments ?? []) }))
    void this.flush() // Claude may be editing right now, and what is on the disk is what counts for it
  }
  addComment(text: string): void {
    const at = this.commenting.value
    this.commenting.value = null
    if (at && text.trim()) this.comments((all) => [...all, { id: `c-${Date.now().toString(36)}`, ...at, text }])
  }
  /** With another text or the same one: what was answered is open again. */
  reopenComment({ answer: _, ...c }: VideoComment, text = c.text): void {
    this.comments((all) => all.map((x) => (x.id === c.id ? { ...c, text } : x)))
  }
  deleteComment(c: VideoComment): void {
    this.comments((all) => all.filter((x) => x.id !== c.id))
  }
  /** leaves the open ones */
  clearAnswered(): void {
    this.comments((all) => all.filter((x) => !x.answer))
  }

  // ---------- saved styles ----------

  async useStyle(name: string): Promise<void> {
    try {
      const parts = await api.styleFor(this.dir, name)
      this.edit((p) => applyStyle(p, parts))
    } catch (e) {
      failed('Could not use this style.')(e)
    }
  }

  // ---------- captions ----------

  /** the part of the recording that a line of the captions takes */
  lineOf(s: CaptionSegment): TimeRange {
    return partsSaid(this.project.value.captions?.segments ?? [], new Set([s.id]), this.duration)[0] ?? { start: s.startSec, end: s.endSec }
  }
  /** Write a word another way wherever it was said; returns how often it was there. */
  replaceWord(find: string, by: string): number {
    let times = 0
    const segments = (this.project.value.captions?.segments ?? []).flatMap((s) => {
      const made = replaceWords(s.text, find, by)
      times += made.times
      return made.times === 0 ? [s] : made.text ? [retext(s, made.text)] : []
    })
    if (times > 0) this.edit((p) => ({ ...p, captions: { ...p.captions!, segments } }))
    return times
  }

  async makeCaptions(): Promise<void> {
    if (this.captioning.value) return
    await this.flush()
    this.captioning.value = { step: this.modelBytes.value > 0 ? 'download' : 'listen', fraction: 0 }
    try {
      const made = await api.transcribeCaptions(this.dir)
      this.modelBytes.value = 0
      this.edit((p) => withNewCaptions(p, made.captions!))
      const repeats = made.captions!.repeats?.length ?? 0
      if (repeats > 0 && this.project.value.cutRepeats !== false) toast('info', `Also cut out: ${repeats === 1 ? 'one sentence' : `${repeats} sentences`} you began and said again.`)
    } catch (e) {
      failed('')(e)
    } finally {
      this.captioning.value = null
    }
  }
}
