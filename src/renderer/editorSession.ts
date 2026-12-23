import { computed, signal } from '@preact/signals'
import { addCut, effectiveCuts, restoreRange, trimOf } from '../shared/edit/cuts'
import { record, redo, startHistory, undo } from '../shared/edit/history'
import type { CaptionProgress, RecordingLoad } from '../shared/ipc'
import { editZoom, freeSpan, MIN_ZOOM_SEC, removeZoom, zoomBlocks, type ZoomBlock } from '../shared/planner/projectEdits'
import type { RecordingMeta } from '../shared/recording/io'
import { sanitizeProject } from '../shared/recording/project'
import type { ProjectFile, TimeRange } from '../shared/recording/types'
import type { PlayerTime, PreviewPlayer } from './player'
import { api, dateOf, failed } from './store'

export type Selection =
  | { kind: 'zoom'; id: string }
  /** marked by dragging over the timeline */
  | { kind: 'range'; range: TimeRange }
  | { kind: 'cut'; range: TimeRange }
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
  /** the recording with the current edits; what the planners take */
  readonly current
  readonly zooms
  readonly selectedZoom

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
    this.current = computed<RecordingMeta>(() => ({ ...this.meta, project: this.project.value }))
    this.zooms = computed(() => zoomBlocks(this.current.value))
    this.selectedZoom = computed(() => {
      const s = this.selection.value
      return s?.kind === 'zoom' ? (this.zooms.value.find((z) => z.id === s.id && !z.disabled) ?? null) : null
    })
  }

  // ---------- editing ----------

  /** `key`: changes with the same key in quick succession are one undo step */
  edit(change: (p: ProjectFile) => ProjectFile, key: string | null = null): void {
    const next = sanitizeProject(change(this.project.value))
    if (JSON.stringify(next) === JSON.stringify(this.project.value)) return
    this.history.value = record(this.history.value, next, key, Date.now())
    this.changed()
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
