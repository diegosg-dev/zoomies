import { computed, signal } from '@preact/signals'
import { addCut, effectiveCuts, effectiveTimeline, restoreRange, trimOf } from '../shared/edit/cuts'
import { record, redo, startHistory, undo } from '../shared/edit/history'
import { MIN_VIEW_SEC, setView } from '../shared/edit/views'
import type { CaptionProgress, RecordingLoad } from '../shared/ipc'
import { editZoom, freeSpan, MIN_ZOOM_SEC, removeZoom, zoomBlocks, type ZoomBlock } from '../shared/planner/projectEdits'
import { recordedViews, type ViewStretch } from '../shared/planner/viewPlanner'
import type { RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import type { ProjectFile, SceneView, TimeRange } from '../shared/recording/types'
import type { PlayerTime, PreviewPlayer } from './player'
import { api, dateOf, failed, toast } from './store'

export type Selection =
  | { kind: 'zoom'; id: string }
  /** marked by dragging over the timeline */
  | { kind: 'range'; range: TimeRange }
  | { kind: 'cut'; range: TimeRange }
  /** the stretch with one view around this moment */
  | { kind: 'view'; at: number }
  | null

export const PANELS = ['look', 'zoom', 'cursor', 'camera', 'captions', 'audio'] as const
export type Panel = (typeof PANELS)[number]

const SAVE_AFTER_MS = 400
const NEW_ZOOM_SEC = 2.5
const NEW_ZOOM_SCALE = 1.8

/** One recording being edited: the project with undo, what is selected, and the player. */
export class EditorSession {
  private readonly history
  readonly meta: RecordingMeta
  readonly duration: number

  readonly player = signal<PreviewPlayer | null>(null)
  readonly time
  readonly playing = signal(false)
  readonly peaks = signal<{ mic?: Float32Array; system?: Float32Array; perSec: number }>({ perSec: 1 })
  readonly selection = signal<Selection>(null)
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

  private saveTimer: number | null = null
  private saving: Promise<void> = Promise.resolve()
  private unsaved = false

  constructor(readonly dir: string, readonly load: RecordingLoad) {
    this.meta = load.meta
    this.duration = load.meta.manifest.durationSec
    this.history = signal(startHistory(load.meta.project))
    this.modelBytes = signal(load.captionsDownloadBytes)
    this.time = signal<PlayerTime>({ t: 0, duration: this.duration, moment: 0 })
    this.project = computed(() => this.history.value.present)
    this.canUndo = computed(() => this.history.value.past.length > 0)
    this.canRedo = computed(() => this.history.value.future.length > 0)
    this.title = computed(() => this.project.value.title ?? dateOf(this.meta.manifest.createdAt))
    this.cuts = computed(() => effectiveCuts(load.cuts, this.project.value, this.duration))
    this.trim = computed(() => trimOf(this.project.value, this.duration))
    this.finishedDuration = computed(() => effectiveTimeline(load.cuts, this.project.value, this.duration)?.durationNew ?? this.duration)
    this.current = computed<RecordingMeta>(() => ({ ...this.meta, project: this.project.value }))
    let lastZoomKey = ''
    let lastZooms: ZoomBlock[] = []
    this.zooms = computed(() => {
      const p = this.project.value
      const motion = p.motion ? `${p.motion.speed ?? ''}:${p.motion.leadSec ?? ''}:${p.motion.staySec ?? ''}` : ''
      const key = `${p.autoZoom !== false}|${p.zoomStrength ?? 1}|${motion}|${JSON.stringify(p.zooms)}`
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
    let lastViewsKey = ''
    let lastViews: ViewStretch[] | null = null
    this.views = computed<ViewStretch[] | null>(() => {
      const p = this.project.value
      if (!load.media.webcam || p.webcamBubble?.enabled === false) {
        lastViewsKey = ''
        return (lastViews = null)
      }
      const tl = effectiveTimeline(load.cuts, p, this.duration)
      const tlKey = tl ? tl.cuts.map((c) => `${c.start}:${c.end}`).join('|') : ''
      const key = `${tlKey}|${p.autoViews === true}|${JSON.stringify(p.views ?? [])}|${JSON.stringify(p.zooms)}`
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

  // ---------- editing ----------

  /** `key`: changes with the same key in quick succession are one undo step */
  edit(change: (p: ProjectFile) => ProjectFile, key: string | null = null): void {
    const prev = this.project.value
    const next = sanitizeProject(change(prev))
    if (next === prev) return
    // Avoid serializing large caption arrays on every slider step when captions did not change
    if (next.captions === prev.captions) {
      const { captions: _a, ...a } = next
      const { captions: _b, ...b } = prev
      if (JSON.stringify(a) === JSON.stringify(b)) return
    } else if (JSON.stringify(next) === JSON.stringify(prev)) {
      return
    }
    this.history.value = record(this.history.value, next, key, Date.now())
    this.changed()
  }
  /** Another program changed project.json: one step that can be undone like any other. */
  takeOver(project: ProjectFile): boolean {
    if (JSON.stringify(project) === JSON.stringify(this.project.value)) return false
    this.history.value = record(this.history.value, project, null, Date.now())
    // what was selected may be gone or somewhere else now
    this.selection.value = null
    this.player.value?.setProject(project)
    return true
  }
  /** Get everything ready for an AI program and copy the request for it. */
  async askAi(): Promise<void> {
    await this.flush()
    try {
      await api.askAi(this.dir)
      toast('info', 'Copied. Paste it into Claude Code and say what you want changed.')
    } catch (e) {
      failed('Could not prepare the recording.')(e)
    }
  }
  undo(): void {
    if (!this.canUndo.value) return
    this.history.value = undo(this.history.value)
    this.changed()
  }
  redo(): void {
    if (!this.canRedo.value) return
    this.history.value = redo(this.history.value)
    this.changed()
  }

  private changed(): void {
    this.player.value?.setProject(this.project.value)
    this.unsaved = true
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
      } catch (e) {
        this.unsaved = true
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

  // ---------- captions ----------

  async makeCaptions(): Promise<void> {
    if (this.captioning.value) return
    await this.flush()
    this.captioning.value = { step: this.modelBytes.value > 0 ? 'download' : 'listen', fraction: 0 }
    try {
      const made = await api.transcribeCaptions(this.dir)
      this.modelBytes.value = 0
      this.edit((p) => ({ ...p, captions: made.captions! }))
    } catch (e) {
      failed('')(e)
    } finally {
      this.captioning.value = null
    }
  }
}
