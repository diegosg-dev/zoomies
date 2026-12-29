import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { applyEdit, type AdoptedOverlay, type EditRequest, type Fetched } from '../../shared/ai/apply'
import { reviewOf, type Sounds } from '../../shared/ai/review'
import { mistakeIsCut } from '../../shared/recorder/mistakes'
import { stillsSafely, takePicture } from '../exporter'
import { changesBetween, MOST_CHANGES, readLeft, type LeftBehind } from '../../shared/ai/changes'
import { changePreferences, type Preference, type PreferenceChange } from '../../shared/ai/preferences'
import { overviewOf, type Overview } from '../../shared/ai/overview'
import { problemsOf } from '../../shared/ai/schema'
import { settingsOf } from '../../shared/ai/settings'
import { deliveryOf } from '../../shared/ai/delivery'
import { searchIn } from '../../shared/ai/search'
import { MOST_FOUND, NOT_TO_TRY, SHEET_COLUMNS, SHEET_OFFSETS, toolOf, type ToolName } from '../../shared/ai/tools'
import type { AgentContent, AgentRequest } from '../../shared/ai/wire'
import type { CutRange, LoudnessMeter } from '../../shared/audio/silence'
import type { StillsRequest } from '../../shared/engineApi'
import { effectiveTimeline } from '../../shared/edit/cuts'
import { LONGEST_SHORT_SEC, SHORTEST_SHORT_SEC, shortOf } from '../../shared/edit/short'
import type { CaptionProgress, EditorFocus, ExportOptions, ExportResult, LibraryItem, RecordingMedia } from '../../shared/ipc'
import { effectiveCameraPath } from '../../shared/planner/projectEdits'
import { cameraAt } from '../../shared/planner/zoomPlanner'
import { nextPlan, planOf, type PlanChange, type PlanList, type PlansChanged, type PlanState, type VideoPlan } from '../../shared/plans'
import type { RecordingMeta } from '../../shared/recording/io'
import { sanitizeProject } from '../../shared/recording/project'
import { parseTopics } from '../../shared/recorder/topics'
import type { StyleParts } from '../../shared/recording/styles'
import { withNewCaptions } from '../../shared/captions/captions'
import type { CaptionSegment, ProjectFile, ScreenSize, TimeRange } from '../../shared/recording/types'
import { outputSize, videoSizes } from '../../shared/render/scenePlan'

/** What the service needs from the app. */
export interface AgentHost {
  recordings(): Promise<LibraryItem[]>
  /** the folder of the recording in the editor */
  openDir(): string | null
  /** what the user has in front of them there */
  focus(): EditorFocus | null
  /** read a recording; throws when there is none of that name */
  read(name: string): Promise<{ dir: string; meta: RecordingMeta }>
  show(dir: string, at?: number): Promise<void>
  silences(dir: string, meta: RecordingMeta): Promise<CutRange[]>
  /** when anything can be heard on the microphone; null = there is none */
  sounds(dir: string, meta: RecordingMeta): Promise<Sounds>
  /** how loud the speaker is over time; null = the recording has no sound */
  levels(dir: string, meta: RecordingMeta): Promise<Pick<LoudnessMeter, 'levels' | 'timeOf'> | null>
  /** what is said in a recording; null = nobody has listened to it yet */
  said(dir: string): Promise<CaptionSegment[] | null>
  /** when the user only waited, and that is still in the video at its own speed */
  waits(dir: string, meta: RecordingMeta): Promise<TimeRange[]>
  /** a recording of its own with these edits; returns its folder */
  makeShort(dir: string, meta: RecordingMeta, project: ProjectFile): Promise<string>
  /** the whole recording once more with the same edits; returns its folder */
  makeVersion(dir: string, meta: RecordingMeta, title: string): Promise<string>
  /** a recording out of a video file; returns its folder */
  importVideo(path: string, title: string | undefined, onProgress: (part: number) => void, signal: AbortSignal): Promise<string>
  /** put a picture next to the finished videos; returns its path */
  savePicture(meta: RecordingMeta, at: number, jpeg: Uint8Array): Promise<string>
  /** read, change and write the edits without anyone coming in between; returns what was saved */
  change(dir: string, act: (now: ProjectFile) => ProjectFile, note: string): Promise<ProjectFile>
  media(dir: string, meta: RecordingMeta): RecordingMedia
  stills(req: StillsRequest): Promise<Uint8Array[]>
  /** why nothing that needs the computer's power can run now; null = it can */
  busy(): string | null
  /** keep a copy of a picture or video in the recording's folder; `forget` deletes that copy */
  adopt(dir: string, path: string): Promise<AdoptedOverlay>
  forget(dir: string, file: string): Promise<void>
  /** the videos the user may make */
  plans(): PlanList
  changePlans(ask: PlanChange, by: string): Promise<PlansChanged>
  /** what is talked about in the next recording, as text: of the plan that is next, or the list without one */
  topics(): string
  saveTopics(text: string): Promise<void>
  /** what the user wants in every video */
  preferences(): Preference[]
  savePreferences(all: Preference[]): void
  /** names of the user's saved styles */
  styles(): string[]
  style(dir: string, name: string): Promise<StyleParts>
  /** the one new recordings get */
  usualStyle(): string | null
  saveStyle(dir: string, meta: RecordingMeta, name: string): Promise<void>
  setUsualStyle(name: string | null): void
  removeStyle(name: string): Promise<void>
  captionsDownloadBytes(): number
  /** `language`: null = what the user chose */
  captions(dir: string, meta: RecordingMeta, onProgress: (p: CaptionProgress) => void, signal: AbortSignal, language: string | null): Promise<ProjectFile>
  cancelExport(): Promise<void>
  /** what `saveUndoSteps` kept, or whatever else is in that file */
  undoSteps(dir: string): Promise<unknown>
  saveUndoSteps(dir: string, steps: UndoStep[]): Promise<void>
  /** what `saveLeft` kept, or whatever else is in that file */
  left(dir: string): Promise<unknown>
  saveLeft(dir: string, left: LeftBehind): Promise<void>
  export(dir: string, options: ExportOptions, onProgress: (part: number) => void): Promise<ExportResult>
  tell(message: string, file?: string): void
}

/** How to take back one edit of an AI program. Kept in the recording's folder, so that it still works tomorrow. */
export interface UndoStep {
  /** the parts of project.json that were changed, as they were before */
  before: Partial<ProjectFile>
  /** the parts that were not there before */
  added: Array<keyof ProjectFile>
  /** fingerprint of the project after the edit: only then can it be taken back */
  after: string
  /** comments that it answered: taken back, they are open again */
  answered?: string[]
}

interface Job {
  what: 'captions' | 'import' | 'export'
  of: string
  state: string
  end: Promise<void>
  running: boolean
  result: string | null
  error: string | null
  stopped: boolean
  cancel(): Promise<void>
}

/** long enough for most, and shorter than programs wait for an answer */
const PATIENCE_MS = 45_000
/** longer side of the pictures; more is made smaller by the AI programs anyway */
const PICTURE_PX = 1400
const MOST_UNDO = 50
/** letters; captions of an hour would otherwise add up */
const MOST_UNDO_TEXT = 4e6
/** longer side of the small pictures on a sheet */
const SHEET_PX = 392
/** letters in one answer; Claude Code refuses more than about 25,000 tokens */
const MOST_TEXT = 50_000
const MOST_READ = 40_000
/** letters of an idea in the list of all */
const SHORT_IDEA = 280

/** a comment changes nothing in the video, so one that was written since is no reason against taking an edit back */
const markOf = (p: ProjectFile): string => createHash('sha1').update(JSON.stringify({ ...sanitizeProject(p), comments: undefined })).digest('hex')
const undoStep = (before: ProjectFile, after: ProjectFile): UndoStep => {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as Array<keyof ProjectFile>
  const changed = keys.filter((k) => k !== 'comments' && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
  const answered = (after.comments ?? []).filter((c) => c.answer && before.comments?.some((b) => b.id === c.id && b.answer !== c.answer)).map((c) => c.id)
  return {
    ...(answered.length > 0 ? { answered } : {}),
    before: Object.fromEntries(changed.filter((k) => before[k] !== undefined).map((k) => [k, before[k]])) as Partial<ProjectFile>,
    added: changed.filter((k) => before[k] === undefined), after: markOf(after)
  }
}
const isStep = (v: unknown): v is UndoStep => {
  const s = v as Partial<UndoStep> | null
  return typeof s === 'object' && s !== null && typeof s.before === 'object' && s.before !== null && Array.isArray(s.added) && typeof s.after === 'string'
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
const text = (t: string): AgentContent => ({ type: 'text', text: t })
const sec = (v: number): number => Math.round(v * 100) / 100
/** one line for every entry: easy to read and much shorter than indented JSON */
const rows = (o: Record<string, unknown>): string =>
  `{\n${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) =>
    ` ${JSON.stringify(k)}: ${Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' ? `[\n${v.map((x) => `  ${JSON.stringify(x)}`).join(',\n')}\n ]` : JSON.stringify(v)}`).join(',\n')}\n}`

/** Does what an AI program asks for. The user stays in charge: every change shows in the editor and can be undone. */
export class AgentService {
  private job: Job | null = null

  constructor(private readonly host: AgentHost, private readonly patienceMs = PATIENCE_MS) {}

  async call({ tool, args, by }: Pick<AgentRequest, 'tool' | 'args' | 'by'>): Promise<AgentContent[]> {
    const known = toolOf(tool)
    if (!known) throw new Error(`There is no tool "${String(tool)}".`)
    const problems = problemsOf(known.inputSchema, args)
    if (problems.length > 0) throw new Error(`Nothing was done:\n${problems.map((p) => `- ${p}`).join('\n')}`)
    const who = String(by || 'An AI program').slice(0, 40)
    const { recording: name, ...rest } = args as { recording?: string } & Record<string, unknown>
    const work: Record<ToolName, () => Promise<AgentContent[]>> = {
      list_recordings: () => this.list(),
      open_recording: () => this.show(name!, rest.at as number | undefined),
      search: () => this.search(name, String(rest.text)),
      import_video: () => this.importVideo(rest as { file: string; title?: string }, who),
      get_recording: () => this.get(name, rest),
      listen: () => this.listen(name, rest),
      look: () => this.look(name, rest),
      check_video: () => this.review(name, rest),
      edit: () => this.edit(name, rest as EditRequest, who),
      undo: () => this.undo(name, who),
      styles: () => this.styles(name, rest, who),
      make_captions: () => this.captions(name, rest.download === true, (rest.language as string | undefined) ?? null, who),
      make_short: () => this.short(name, rest as unknown as { parts: TimeRange[]; title: string }, who),
      make_version: () => this.version(name, String(rest.title), who),
      save_picture: () => this.picture(name, rest as { at: number; try?: EditRequest }, who),
      export: () => this.export(name, rest, who),
      check_job: () => this.check(),
      cancel_job: () => this.cancel(),
      video_plans: () => this.plans(rest),
      plan_videos: () => this.plan(rest as PlanChange, who),
      topics: () => this.topics(rest.write as string | undefined, who),
      preferences: () => this.preferences(rest as PreferenceChange, who)
    }
    return work[known.name]()
  }

  /** Short for all of them, because a list of ideas gets long; everything for one. */
  private async plans({ plan: id, state }: { plan?: string; state?: PlanState }): Promise<AgentContent[]> {
    const all = this.host.plans()
    const base = (p: VideoPlan) => ({
      id: p.id, title: p.title, state: p.state, ...(p.id === all.next ? { film_next: true } : {}), ...(p.by ? { suggested_by: p.by } : {}),
      ...(p.recordings.length > 0 ? { recordings: p.recordings } : {})
    })
    if (id !== undefined) {
      const p = all.plans.find((x) => x.id === id)
      if (!p) throw new Error(`There is no plan "${id}". video_plans without plan has them all.`)
      return [text(`${rows({ ...base(p), idea: p.idea || undefined })}\n${p.topics.trim() ? `Its topics:\n${p.topics}` : 'It has no topics yet.'}`)]
    }
    const some = all.plans.filter((p) => state === undefined || p.state === state)
    if (some.length === 0) return [text(all.plans.length > 0 ? `No plan is ${state} now.` : 'No videos are planned yet.')]
    const lines = some.map((p) => ({ ...base(p), ...(p.idea ? { idea: p.idea.length > SHORT_IDEA ? `${p.idea.slice(0, SHORT_IDEA)}…` : p.idea } : {}), topics: parseTopics(p.topics).length }))
    let size = 0
    const fit = lines.filter((l) => (size += JSON.stringify(l).length + 4) < MOST_TEXT)
    return [text(rows({ note: fit.length < lines.length ? `Only the first ${fit.length} of ${lines.length}, or it would be too much at once. Use state for fewer.` : undefined, plans: fit }))]
  }

  private async plan(ask: PlanChange, who: string): Promise<AgentContent[]> {
    const { list, added, replaced, removed, did } = await this.host.changePlans(ask, who)
    if (did.length === 0) return [text('Nothing is different: it was like that already.')]
    this.host.tell(did.length > 3 ? `${who} changed your planned videos in ${did.length} places.` : `${who} ${did.join(', ')} in your planned videos.`)
    const now = nextPlan(list)
    // the user may have written it, and there is no undo for plans
    const old = replaced.map((p) => {
      const after = list.plans.find((x) => x.id === p.id)!
      return { id: p.id, ...(after.title !== p.title ? { title: p.title } : {}), ...(after.idea !== p.idea && p.idea ? { idea: p.idea } : {}), ...(after.topics !== p.topics && p.topics ? { topics: p.topics } : {}), ...(after.state !== p.state ? { state: p.state } : {}) }
    }).filter((o) => Object.keys(o).length > 1)
    return [text([
      `Done: ${did.join(', ')}. The user sees it in Zoomies.`,
      added.length > 0 ? `New: ${added.map((id) => `${id} (${list.plans.find((p) => p.id === id)!.title})`).join(', ')}.` : '',
      now ? `Filmed next: ${now.title} (${now.id}).` : 'No plan is next yet.',
      old.length > 0 ? `It replaced this, in case the user wants it back:\n${rows({ before: old })}` : '',
      removed.length > 0 ? `Removed, in case the user wants it back (add makes it anew):\n${rows({ removed: removed.map(({ by: _, ...p }) => p) })}` : ''
    ].filter(Boolean).join('\n'))]
  }

  /** What the user will talk about in the next recording. */
  private async topics(write: string | undefined, who: string): Promise<AgentContent[]> {
    const before = this.host.topics()
    if (write === undefined) return [text(before.trim() ? before : 'The list is empty.')]
    const made = parseTopics(write)
    if (write.trim() && made.length === 0) throw new Error('Nothing was done: there is no topic in that.')
    await this.host.saveTopics(write)
    this.host.tell(made.length > 0 ? `${who} wrote your list of topics.` : `${who} emptied your list of topics.`)
    return [text(`The list has ${count(made.length, 'topic')} now${made.length > 0 ? `: ${made.map((t) => t.title).join(' | ')}` : ''}.${before.trim() && before !== write ? `\nIt replaced this, in case the user wants it back:\n${before}` : ''}`)]
  }

  /** What the user likes in every video. */
  private async preferences(ask: PreferenceChange, who: string): Promise<AgentContent[]> {
    const { all, did } = changePreferences(this.host.preferences(), ask, who)
    if (did.length > 0) {
      this.host.savePreferences(all)
      this.host.tell(`${who} ${did.join(', ')} for every video.`)
    }
    return [text([did.length > 0 ? `Done: ${did.join(', ')}. The user sees it.` : '', all.length > 0 ? rows({ preferences: all }) : 'Nothing is noted yet.'].filter(Boolean).join('\n'))]
  }

  /** the recording that is meant */
  private async at(name: string | undefined): Promise<{ dir: string; meta: RecordingMeta }> {
    const open = this.host.openDir()
    if (name === undefined && !open) throw new Error('No recording is open in Zoomies. Name one from list_recordings.')
    return this.host.read(name ?? basename(open!))
  }

  private async list(): Promise<AgentContent[]> {
    const open = this.host.openDir()
    const all = (await this.host.recordings()).map((r) => ({
      recording: basename(r.dir), title: r.title ?? undefined, recorded: r.manifest.createdAt, seconds: sec(r.manifest.durationSec),
      voice: r.manifest.files.micAudio !== null, camera: r.manifest.files.webcam !== null, ...(r.dir === open ? { open: true } : {})
    }))
    return [text(all.length > 0 ? rows({ recordings: all }) : 'There are no recordings yet. The user makes one with the record button in Zoomies.')]
  }

  private async show(name: string, at?: number): Promise<AgentContent[]> {
    const { dir, meta } = await this.host.read(name)
    const { durationSec } = meta.manifest
    if (at !== undefined && at > durationSec) throw new Error(`The recording ends at ${sec(durationSec)} s.`)
    if (this.host.openDir() !== dir || at !== undefined) await this.host.show(dir, at)
    return [text(`${name} is open in Zoomies${at === undefined ? '' : ` at ${sec(at)} s`}.`)]
  }

  private async get(name: string | undefined, { from = 0, to = Infinity, words = false }: { from?: number; to?: number; words?: boolean }): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const o = overviewOf(meta, await this.host.silences(dir, meta))
    const left = await this.left(dir)
    const since = left ? changesBetween(meta, left.project, meta.project).slice(0, MOST_CHANGES) : []
    const byHand = left && (since.length > 0 || left.earlier.length > 0)
      ? { ...(since.length > 0 ? { since_your_last_edit: since } : {}), ...(left.earlier.length > 0 ? { earlier: left.earlier } : {}) } : undefined
    let end = Math.min(to, o.recordingSec)
    let made = this.describe(dir, meta, o, from, end, words, byHand)
    // an hour of talking is more than an AI program takes at once
    while (made.length > MOST_TEXT && end - from > 10) {
      end = Math.floor(from + (end - from) * Math.min(0.9, MOST_TEXT / made.length))
      made = this.describe(dir, meta, o, from, end, words, byHand, `This is only what happens until ${end} s, or it would be too much at once. Go on with from: ${end}.`)
    }
    return [text(made)]
  }

  private describe(dir: string, meta: RecordingMeta, o: Overview, from: number, to: number, words: boolean, byHand: object | undefined, note?: string): string {
    const within = <T extends TimeRange>(all: T[]): T[] => all.filter((r) => r.end >= from && r.start <= to)
    const { files } = meta.manifest
    const { captions } = meta.project
    const focus = this.host.openDir() === dir ? this.host.focus() : null
    const plan = planOf(this.host.plans(), basename(dir))
    return rows({
      note, recording: basename(dir), title: o.title ?? undefined, open_in_zoomies: this.host.openDir() === dir,
      user: focus ? { playhead: sec(focus.at), ...(focus.playing ? { playing: true } : {}), selected: focus.selected ? { ...focus.selected, start: sec(focus.selected.start), end: sec(focus.selected.end) } : 'nothing' } : undefined,
      preferences: this.host.preferences().length > 0 ? this.host.preferences().map(({ id, text: t }) => ({ id, text: t })) : undefined,
      plan: plan ? { id: plan.id, title: plan.title, ...(plan.idea ? { idea: plan.idea } : {}), topics: parseTopics(plan.topics).map((t) => t.title) } : undefined,
      comments: o.comments.length > 0 ? o.comments.filter((c) => (c.end ?? c.start) >= from && c.start <= to) : undefined,
      changed_by_user: byHand,
      imported: meta.manifest.imported ? 'a video from somewhere else: no clicks, windows or typing are known, and a pointer in it is part of the picture' : undefined,
      camera_only: meta.manifest.cameraOnly ? 'only the camera was filmed: zooms, marks and hidden places have nothing to act on; closer in camera_moves brings the face nearer' : undefined,
      screen: o.screen, recording_seconds: o.recordingSec, finished_video_seconds: o.finishedSec,
      has: { voice: files.micAudio !== null, computer_sound: files.systemAudio !== null, camera: files.webcam !== null },
      ...settingsOf(meta.project, files.webcam !== null),
      speech: captions
        ? within(captions.segments.map((s) => ({ id: s.id, start: sec(s.startSec), end: sec(s.endSec), text: s.text })))
        : files.micAudio || files.systemAudio ? 'not known yet: use make_captions' : 'the recording has no sound',
      words: words ? (o.speech?.words ?? []).filter(([a, b]) => b >= from && a <= to) : undefined,
      cuts: within(o.cuts),
      speeds: o.speeds.length > 0 ? within(o.speeds) : undefined,
      hidden: o.hidden.length > 0 ? within(o.hidden) : undefined,
      zooms: o.zooms.filter((z) => z.endSec >= from && z.startSec <= to).map(({ startSec, endSec, center, disabled, added: _, by: __, ...z }) => ({
        id: z.id, start: startSec, end: endSec, ...center, scale: z.scale, ...(disabled ? { on: false } : {}),
        ...(z.id.startsWith('live-') ? { chosen_live: true } : {}), ...(z.still ? { still: true } : {}), ...(z.glass ? { glass: true } : {}), ...(z.instant ? { instant: true } : {})
      })),
      views: o.views ? within(o.views).map(({ by, ...v }) => ({ ...v, ...(by === 'Zoomies' ? {} : { chosen: true }) })) : undefined,
      camera_moves: o.cameraMoves.length > 0 ? within(o.cameraMoves).map(({ hidden, aim, ...m }) => ({ ...m, ...(hidden ? { show: false } : {}), ...aim })) : undefined,
      texts: o.texts.length > 0 ? within(o.texts) : undefined,
      marks: o.marks.length > 0 ? within(o.marks) : undefined,
      volumes: o.volumes.length > 0 ? within(o.volumes).map(({ start, end, mic, system }) => ({ start, end, ...(mic === undefined ? {} : { voice: mic }), ...(system === undefined ? {} : { computer_sound: system }) })) : undefined,
      overlays: o.overlays.length > 0 ? within(o.overlays).map(({ width: _w, height: _h, place, ...one }) => ({ ...one, ...(place ? { x: place.x, y: place.y, width: place.w } : { fill: true }) })) : undefined,
      styles: this.host.styles().length > 0 ? this.host.styles() : undefined,
      chapters: o.chapters.length > 0 ? o.chapters.filter((c) => c.at >= from && c.at <= to) : undefined,
      mistake_key: o.mistakes.length > 0 ? o.mistakes.filter((t) => t >= from && t <= to).map((t) => ({ at: t, cut: mistakeIsCut(t, meta.project) })) : undefined,
      clicks: o.clicks.filter(([t]) => t >= from && t <= to).map(([t, x, y]) => ({ t, x, y })),
      // the one in use when this part begins counts too
      windows: o.windows.length > 0 ? o.windows.filter((w, i) => w.at <= to && (o.windows[i + 1]?.at ?? Infinity) > from) : undefined,
      typing: within(o.typing), scrolling: within(o.scrolling)
    })
  }

  private async review(name: string | undefined, part: { from?: number; to?: number }): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const [silences, sounds, waits] = await Promise.all([this.host.silences(dir, meta), this.host.sounds(dir, meta).catch(() => null), this.host.waits(dir, meta).catch(() => [])])
    const { findings, more, reads } = reviewOf(meta, silences, sounds, part, waits)
    const sound = meta.manifest.files.micAudio ?? meta.manifest.files.systemAudio
    return [text([
      sound && !meta.project.captions ? 'Nobody has listened to this recording yet, so nothing is known about what is said. Use make_captions, then this again.' : '',
      findings.length === 0 ? 'Nothing stands out.' : `Worth a look, in seconds of the recording:\n${findings.map((f) => `- ${f.at} s, ${f.kind}: ${f.what}`).join('\n')}`,
      more > 0 ? `and ${more} more of the same kinds: use from and to to see all of a part.` : '',
      reads && `The finished video says (a new line = words were cut out before it):\n${reads.length > MOST_READ ? `${reads.slice(0, MOST_READ)} … (use from for the rest)` : reads}`
    ].filter(Boolean).join('\n\n'))]
  }

  /** Where something is said, in all recordings or in one. */
  private async search(name: string | undefined, ask: string): Promise<AgentContent[]> {
    const one = name === undefined ? null : await this.host.read(name)
    const all = one ? [{ dir: one.dir, title: one.meta.project.title }] : (await this.host.recordings()).map((r) => ({ dir: r.dir, title: r.title ?? undefined }))
    const unheard: string[] = []
    const found: Array<{ recording: string; title?: string; start: number; end: number; text: string }> = []
    for (const { dir, title } of all) {
      const lines = await this.host.said(dir).catch(() => null)
      if (!lines) unheard.push(basename(dir))
      else found.push(...searchIn(lines, ask).map((f) => ({ recording: basename(dir), ...(title ? { title } : {}), start: sec(f.start), end: sec(f.end), text: f.text })))
    }
    return [text([
      found.length === 0 ? 'Nobody says that.' : rows({ note: found.length > MOST_FOUND ? `The first ${MOST_FOUND} of ${found.length}: use more words, or name one recording.` : undefined, found: found.slice(0, MOST_FOUND) }),
      unheard.length > 0 ? `Not searched, because nobody has listened to them yet (make_captions does): ${unheard.slice(0, 30).join(', ')}${unheard.length > 30 ? ` and ${unheard.length - 30} more` : ''}.` : ''
    ].filter(Boolean).join('\n'))]
  }

  /** How it is said, not only what. */
  private async listen(name: string | undefined, { from = 0, to = Infinity }: { from?: number; to?: number }): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const { captions } = meta.project
    if (!captions) throw new Error('Nobody has listened to this recording yet. Use make_captions, then this again.')
    const levels = await this.host.levels(dir, meta)
    let end = Math.min(to, meta.manifest.durationSec)
    let made = ''
    for (;;) {
      const { usual, lines, takes } = deliveryOf(captions.segments, levels, { from, to: end })
      if (lines.length === 0) return [text('Nobody speaks there.')]
      made = rows({
        note: `loudness is in decibels against what is usual for this speaker, pauses in seconds.${end < Math.min(to, meta.manifest.durationSec) ? ` This is only until ${end} s, or it would be too much at once. Go on with from: ${end}.` : ''}`,
        usual, takes: takes.length > 0 ? takes : undefined, lines
      })
      if (made.length <= MOST_TEXT || end - from < 10) return [text(made)]
      end = Math.floor(from + (end - from) * Math.min(0.9, MOST_TEXT / made.length))
    }
  }

  private async styles(name: string | undefined, { save, for_new: forNew, remove }: { save?: string; for_new?: string; remove?: string }, who: string): Promise<AgentContent[]> {
    const did: string[] = []
    if (save !== undefined) {
      const { dir, meta } = await this.at(name)
      await this.host.saveStyle(dir, meta, save)
      did.push(`saved the style “${save.trim()}”`)
    }
    if (forNew !== undefined) {
      this.host.setUsualStyle(forNew.trim() || null)
      did.push(forNew.trim() ? `chose “${forNew.trim()}” for new recordings` : 'chose no style for new recordings')
    }
    if (remove !== undefined) {
      if (!this.host.styles().includes(remove)) throw new Error(`There is no style "${remove}"; there is ${this.host.styles().join(', ') || 'none'}.${did.length > 0 ? ` Done before that: ${did.join(', ')}.` : ''}`)
      await this.host.removeStyle(remove)
      did.push(`deleted the style “${remove}”`)
    }
    if (did.length > 0) this.host.tell(`${who} ${did.join(', ')}.`)
    const all = this.host.styles()
    return [text([
      did.length > 0 ? `Done: ${did.join(', ')}.` : '',
      all.length > 0 ? rows({ styles: all, for_new_recordings: this.host.usualStyle() ?? 'none' }) : 'There are no saved styles yet.'
    ].filter(Boolean).join('\n'))]
  }

  /** The recording as it would be after an edit that nobody makes. */
  private async tried(dir: string, meta: RecordingMeta, ask: EditRequest | undefined, silences: CutRange[]): Promise<{ meta: RecordingMeta; notes: string[] }> {
    if (ask === undefined) return { meta, notes: [] }
    const not = Object.keys(ask).filter((k) => NOT_TO_TRY.includes(k) || k === 'recording')
    const problems = [...not.map((k) => `try.${k}: this cannot be tried, only edited`), ...problemsOf(toolOf('edit')!.inputSchema, ask, 'try')]
    if (problems.length > 0) throw new Error(`Nothing was done:\n${problems.map((p) => `- ${p}`).join('\n')}`)
    const { project, warnings } = applyEdit(meta, silences, ask)
    return { meta: { ...meta, project }, notes: warnings }
  }

  private async picture(name: string | undefined, { at, try: ask }: { at: number; try?: EditRequest }, who: string): Promise<AgentContent[]> {
    this.free()
    const { dir, meta: now } = await this.at(name)
    const { durationSec } = now.manifest
    if (at > durationSec) throw new Error(`The recording ends at ${sec(durationSec)} s; there is nothing at ${at}.`)
    const silences = await this.host.silences(dir, now)
    const { meta, notes } = await this.tried(dir, now, ask, silences)
    const { jpeg, width, height } = await takePicture({ stills: this.host.stills, media: this.host.media(dir, meta) }, meta, silences, at)
    const path = await this.host.savePicture(meta, at, jpeg)
    this.host.tell(`${who} saved a picture.`)
    return [text([`Saved ${path} (${width} x ${height}).`, ...notes.map((n) => `Note: ${n}`)].join('\n'))]
  }

  private async look(name: string | undefined, { at, across, raw = false, try: ask }: { at?: number[]; across?: number[]; raw?: boolean; try?: EditRequest }): Promise<AgentContent[]> {
    this.free()
    if (raw && ask) throw new Error('raw shows the recorded screen without any edits; leave it out with try.')
    const { dir, meta: now } = await this.at(name)
    const silences = await this.host.silences(dir, now)
    const { meta, notes } = await this.tried(dir, now, ask, silences)
    const { manifest: { durationSec, screen }, project } = meta
    const timeline = effectiveTimeline(silences, project, durationSec)
    const late = [...(at ?? []), ...(across ?? [])].filter((t) => t > durationSec)
    if (late.length > 0) throw new Error(`The recording ends at ${sec(durationSec)} s; there is nothing at ${late.join(', ')}.`)
    if (raw && across) throw new Error('across shows the finished video; use at with raw.')
    const length = timeline?.durationNew ?? durationSec
    const moments = [...new Set(at ?? (across ? [] : Array.from({ length: 6 }, (_, i) => {
      const t = ((i + 0.5) / 6) * length
      return sec(timeline?.toOld(t) ?? t)
    })))].sort((a, b) => a - b)
    const out = pictureSize(screen, raw ? '16:9' : project.aspect)
    const draw = (of: Pick<StillsRequest, 'at' | 'out' | 'raw' | 'columns'>): Promise<Uint8Array[]> =>
      stillsSafely(this.host.stills, { meta, media: this.host.media(dir, meta), cuts: timeline?.cuts ?? [], speeds: timeline?.speeds ?? [], aspect: project.aspect ?? '16:9', ...of })
    const tried = ask ? [text(['Only tried, nothing is changed. Use edit with the same fields to make it so.', ...notes.map((n) => `Note: ${n}`)].join('\n'))] : []
    const image = (jpeg: Uint8Array): AgentContent => ({ type: 'image', data: Buffer.from(jpeg).toString('base64'), mimeType: 'image/jpeg' })
    const sheets: AgentContent[] = []
    if (across) {
      const camera = effectiveCameraPath(meta, timeline)
      const small = pictureSize(screen, project.aspect, SHEET_PX)
      for (const t of [...new Set(across)].sort((a, b) => a - b)) {
        const middle = timeline?.toNew(t) ?? t
        const cut = timeline?.cuts.find((c) => t >= c.start - 0.05 && t <= c.end + 0.05)
        const shown = SHEET_OFFSETS.map((o) => middle + o).filter((n) => n >= 0 && n < length - 0.02)
        const [jpeg] = await draw({ at: shown.map((n) => timeline?.toOld(n) ?? n), out: small, raw: false, columns: SHEET_COLUMNS })
        sheets.push(text([
          `Across ${sec(t)} s${cut ? `, the cut from ${sec(cut.start)} to ${sec(cut.end)} s` : ''}, ${sec(middle)} s into the finished video. In rows from the left:`,
          ...shown.map((n, i) => `${i + 1}: ${sec(n)} s, from ${sec(timeline?.toOld(n) ?? n)} s of the recording, zoom ${sec(cameraAt(camera, n).zoom)}`)
        ].join('\n')), image(jpeg!))
      }
      if (moments.length === 0) return [...tried, ...sheets]
    }
    const pictures = await draw({ at: moments, out, raw })
    const factor = screen.width / out.width
    return [...tried, ...pictures.flatMap((jpeg, i): AgentContent[] => {
      const t = moments[i]!
      const gone = timeline?.cuts.some((c) => t > c.start && t < c.end)
      const about = raw
        ? `the recorded screen; ${factor === 1 ? 'its pixels are x and y' : `multiply places in this picture by ${factor.toFixed(3)} for x and y`}`
        : gone ? 'this moment is cut out and not in the video' : `${sec(timeline?.toNew(t) ?? t)} s into the finished video`
      return [text(`At ${t} s: ${about}`), image(jpeg)]
    }), ...sheets]
  }

  private async edit(name: string | undefined, ask: EditRequest, who: string): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const silences = await this.host.silences(dir, meta)
    let before = meta.project
    let summary = ''
    let warnings: string[] = []
    const fetched: Fetched = { media: [], style: null }
    let project: ProjectFile
    try {
      for (const o of ask.add_overlays ?? []) fetched.media.push(await this.host.adopt(dir, o.file))
      if (ask.style) fetched.style = await this.host.style(dir, ask.style)
      project = await this.host.change(dir, (now) => {
        before = now
        const made = applyEdit({ ...meta, project: now }, silences, ask, fetched)
        ;({ summary, warnings } = made)
        return made.project
      }, `${who}: ${describe(ask)}`)
    } catch (e) {
      // nothing was changed, so nothing needs these copies
      for (const { file } of fetched.media) await this.host.forget(dir, file).catch(() => undefined)
      if (fetched.style?.background.image) await this.host.forget(dir, fetched.style.background.image).catch(() => undefined)
      throw e
    }
    await this.remember(dir, before, project)
    await this.leave(dir, meta, before, project)
    const now = overviewOf({ ...meta, project }, silences)
    return [text([
      `Done: ${summary}. The finished video is now ${now.finishedSec} s long.`,
      ...warnings.map((w) => `Note: ${w}`),
      ...(ask.add_zooms || ask.change_zooms || ask.remove_zooms
        ? [`Zooms now: ${now.zooms.filter((z) => !z.disabled).map((z) => `${z.id} ${z.startSec}-${z.endSec} s`).join(', ') || 'none'}`] : []),
      this.host.openDir() === dir ? 'The user sees it in Zoomies.' : 'This recording is not open in Zoomies; open_recording shows it to the user.'
    ].join('\n'))]
  }

  private async short(name: string | undefined, { parts, title }: { parts: TimeRange[]; title: string }, who: string): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const { durationSec, files } = meta.manifest
    const problems = parts.flatMap((p, i) => (p.end <= p.start ? [`parts[${i}]: end (${p.end}) has to be after start (${p.start})`] : p.start >= durationSec ? [`parts[${i}]: begins after the end of the recording (${sec(durationSec)} s)`] : []))
    if (!title.trim()) problems.push('title: needs one')
    if (problems.length > 0) throw new Error(`Nothing was made:\n${problems.map((p) => `- ${p}`).join('\n')}`)
    const project = sanitizeProject(shortOf(meta.project, parts.map((p) => ({ start: p.start, end: Math.min(p.end, durationSec) })), title.trim()))
    const seconds = effectiveTimeline(await this.host.silences(dir, meta), project, durationSec)?.durationNew ?? durationSec
    if (seconds < SHORTEST_SHORT_SEC || seconds > LONGEST_SHORT_SEC) throw new Error(`Nothing was made: these parts are ${sec(seconds)} s long without their cuts. A short has ${SHORTEST_SHORT_SEC} to ${LONGEST_SHORT_SEC} s, best 30 to 60.`)
    const words = (project.captions?.segments ?? []).flatMap((s) => s.words ?? [])
    const inside = parts.flatMap((p) => [p.start, p.end]).flatMap((at) => {
      const w = words.find((x) => x.startSec < at - 0.02 && x.endSec > at + 0.02)
      return w ? [`${sec(at)} s is inside the word "${w.text}" (${sec(w.startSec)} to ${sec(w.endSec)} s); edit can change trim and cuts of the short`] : []
    })
    const made = basename(await this.host.makeShort(dir, meta, project))
    this.host.tell(`${who} made a short: ${project.title}. It is with your recordings.`)
    return [text([
      `Made ${made}, ${sec(seconds)} s long and vertical. ${basename(dir)} is as it was. Use look and check_video with recording: "${made}" to see whether everything that matters is in the narrow picture.`,
      ...inside.map((w) => `Note: ${w}`),
      ...((files.micAudio || files.systemAudio) && !project.captions ? ['Note: it has no captions, and most people watch shorts without sound. make_captions with its name makes them.'] : [])
    ].join('\n'))]
  }

  private async version(name: string | undefined, title: string, who: string): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    if (!title.trim()) throw new Error('Nothing was made: title needs one.')
    const made = basename(await this.host.makeVersion(dir, meta, title.trim()))
    this.host.tell(`${who} made another version: ${title.trim()}. It is with your recordings.`)
    return [text(`Made ${made}. It has the same edits as ${basename(dir)}, which stays as it is. Use every tool with recording: "${made}"; open_recording shows it to the user.`)]
  }

  private importVideo({ file, title }: { file: string; title?: string }, who: string): Promise<AgentContent[]> {
    this.free()
    const giveUp = new AbortController()
    return this.start('import', file, async () => giveUp.abort(), async (say) => {
      const dir = await this.host.importVideo(file, title, (part) => say(`${Math.floor(part * 100)}%`), giveUp.signal)
      const { meta } = await this.host.read(basename(dir))
      const { durationSec, screen, files } = meta.manifest
      this.host.tell(`${who} imported ${meta.project.title ?? 'a video'}. It is with your recordings.`)
      return `Made ${basename(dir)} out of it: ${sec(durationSec)} s, ${screen.width} x ${screen.height}, ${files.micAudio ? 'with sound. make_captions tells what is said in it.' : 'without sound.'}`
    })
  }

  private async steps(dir: string): Promise<UndoStep[]> {
    const kept = await this.host.undoSteps(dir).catch(() => [])
    return Array.isArray(kept) ? kept.filter(isStep) : []
  }

  private async remember(dir: string, before: ProjectFile, after: ProjectFile): Promise<void> {
    const steps = [...(await this.steps(dir)), undoStep(before, after)].slice(-MOST_UNDO)
    while (steps.length > 1 && JSON.stringify(steps).length > MOST_UNDO_TEXT) steps.shift()
    // the user can undo it in any case
    await this.host.saveUndoSteps(dir, steps).catch((e) => console.error('undo of AI programs:', e))
  }

  private async left(dir: string): Promise<LeftBehind | null> {
    return readLeft(await this.host.left(dir).catch(() => null), sanitizeProject)
  }

  /** So that the next round knows what the user changed by hand. `before`: as the user had it right before this edit. */
  private async leave(dir: string, meta: RecordingMeta, before: ProjectFile, after: ProjectFile): Promise<void> {
    const last = await this.left(dir)
    const earlier = last ? [...last.earlier, ...changesBetween(meta, last.project, before)].slice(-MOST_CHANGES) : []
    await this.host.saveLeft(dir, { project: after, earlier }).catch((e) => console.error('what AI programs left:', e))
  }

  private async undo(name: string | undefined, who: string): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const steps = await this.steps(dir)
    const last = steps.pop()
    if (!last) throw new Error('There is no edit of yours to take back.')
    let before = meta.project
    const after = await this.host.change(dir, (now) => {
      before = now
      if (markOf(now) !== last.after) throw new Error('Nothing was undone: the recording was changed after your last edit, and that would be lost. Read it again and use edit.')
      const kept = Object.fromEntries(Object.entries(now).filter(([k]) => !(last.added as string[]).includes(k))) as unknown as ProjectFile
      const comments = now.comments?.map(({ answer, ...c }) => (answer && !last.answered?.includes(c.id) ? { ...c, answer } : c))
      return sanitizeProject({ ...kept, ...last.before, ...(comments ? { comments } : {}) })
    }, `${who} took back its last change`)
    await this.host.saveUndoSteps(dir, steps)
    await this.leave(dir, meta, before, after)
    return [text(`Your last edit is taken back.${steps.length > 0 ? ` ${steps.length} earlier ones can be undone too.` : ''}`)]
  }

  // ---------- what takes longer ----------

  private free(): void {
    const why = this.host.busy()
    if (why) throw new Error(why)
  }

  private async captions(name: string | undefined, download: boolean, language: string | null, who: string): Promise<AgentContent[]> {
    this.free()
    const { dir, meta } = await this.at(name)
    if (!meta.manifest.files.micAudio && !meta.manifest.files.systemAudio) throw new Error('This recording has no sound.')
    const bytes = this.host.captionsDownloadBytes()
    if (bytes > 0 && !download) throw new Error(`Captions need a speech model first, a one-time download of ${Math.round(bytes / 1e6)} MB. Ask the user, then call this again with download: true.`)
    const giveUp = new AbortController()
    return this.start('captions', dir, async () => giveUp.abort(), async (say) => {
      const made = await this.host.captions(dir, meta, (p) => say(`${p.step === 'download' ? 'downloading the speech model' : 'listening'}, ${Math.floor(p.fraction * 100)}%`), giveUp.signal, language)
      giveUp.signal.throwIfAborted()
      let before = meta.project
      const after = await this.host.change(dir, (now) => {
        before = now
        return withNewCaptions(now, made.captions!)
      }, `${who} made captions`)
      await this.remember(dir, before, after)
      await this.leave(dir, meta, before, after)
      const repeats = made.captions!.repeats?.length ?? 0
      return `Captions are ready: ${made.captions!.segments.length} sentences. get_recording has them now.${repeats > 0 && after.cutRepeats !== false ? ` ${count(repeats, 'attempt')} at a sentence that was said again ${repeats === 1 ? 'is' : 'are'} cut out now; restore brings them back.` : ''}`
    })
  }

  private async export(name: string | undefined, { size = 1080, fps = 60, steady = false }: { size?: number; fps?: number; steady?: boolean }, who: string): Promise<AgentContent[]> {
    this.free()
    const { dir, meta } = await this.at(name)
    const sizes = videoSizes(meta.manifest.screen, meta.project.aspect).map((s) => s.short)
    if (!sizes.includes(size)) throw new Error(`size: this recording can be ${sizes.join(', ')}.`)
    if (fps !== 30 && fps !== 60) throw new Error('fps: 30 or 60.')
    return this.start('export', dir, () => this.host.cancelExport(), async (say) => {
      this.host.tell(`${who} is exporting the video.`)
      const r = await this.host.export(dir, { size, fps, steady }, (part) => say(`${Math.floor(part * 100)}%`))
      this.host.tell('The video is ready.', r.outPath)
      return `The video is ready: ${r.outPath} (${(r.bytes / 1e6).toFixed(1)} MB)${r.srtPath ? `, captions: ${r.srtPath}` : ''}${r.chapters ? `\nChapters for the description:\n${r.chapters}` : ''}`
    })
  }

  private start(what: Job['what'], dir: string, cancel: Job['cancel'], work: (say: (state: string) => void) => Promise<string>): Promise<AgentContent[]> {
    if (this.job?.running) throw new Error(`Zoomies is still busy with the ${this.job.what} of ${this.job.of} (${this.job.state}). Use check_job.`)
    const job: Job = { what, of: basename(dir), state: 'starting', running: true, result: null, error: null, stopped: false, cancel, end: Promise.resolve() }
    job.end = work((s) => (job.state = s)).then((r) => { job.result = r }, (e: unknown) => { job.error = e instanceof Error ? e.message : String(e) })
      .finally(() => { job.running = false })
    this.job = job
    return this.check()
  }

  private async cancel(): Promise<AgentContent[]> {
    const { job } = this
    if (!job?.running) return [text('Nothing is running.')]
    job.stopped = true
    // an export that is still getting ready does not listen yet
    for (let i = 0; i < 40 && job.running; i++) {
      await job.cancel().catch(() => undefined)
      await Promise.race([job.end, new Promise((r) => setTimeout(r, 250))])
    }
    if (job.running) return [text(`The ${job.what} of ${job.of} will stop in a moment. Use check_job to be sure.`)]
    return this.check()
  }

  private async check(): Promise<AgentContent[]> {
    const { job } = this
    if (!job) return [text('Nothing is running.')]
    let timer: NodeJS.Timeout | undefined
    await Promise.race([job.end, new Promise((r) => (timer = setTimeout(r, this.patienceMs)))])
    clearTimeout(timer)
    if (job.running) return [text(`Still working on the ${job.what} of ${job.of}: ${job.state}. Call check_job again.`)]
    if (job.error && job.stopped) return [text(`Stopped: the ${job.what} of ${job.of}.`)]
    if (job.error) throw new Error(`The ${job.what} of ${job.of} did not work: ${job.error}`)
    return [text(job.result!)]
  }
}

/** Shape of the video, small enough to be looked at. */
function pictureSize(screen: ScreenSize, aspect: ProjectFile['aspect'], longer = PICTURE_PX): ScreenSize {
  const full = outputSize(screen, aspect)
  return outputSize(screen, aspect, Math.min(1, longer / Math.max(full.width, full.height)))
}

/** For the user, in a few words. */
function describe(a: EditRequest): string {
  const n = (all: unknown[] | undefined, what: string): string[] => (all ? [`${all.length} ${what}`] : [])
  const zooms = [...(a.add_zooms ?? []), ...(a.change_zooms ?? []), ...(a.remove_zooms ?? [])]
  const texts = [...(a.add_texts ?? []), ...(a.change_texts ?? []), ...(a.remove_texts ?? [])]
  const marks = [...(a.add_marks ?? []), ...(a.change_marks ?? []), ...(a.remove_marks ?? [])]
  const tops = [...(a.add_overlays ?? []), ...(a.change_overlays ?? []), ...(a.remove_overlays ?? [])]
  return [
    ...n(a.cut, 'cut'), ...n(a.cut_said, a.cut_said?.length === 1 ? 'line cut out' : 'lines cut out'), ...n(a.restore, 'brought back'), ...(a.trim ? ['new beginning and end'] : []),
    ...(a.speeds ? ['speed'] : []), ...(a.volumes ? ['loudness'] : []), ...n(a.hide, a.hide?.length === 1 ? 'place hidden' : 'places hidden'), ...n(a.unhide, 'shown again'),
    ...n(zooms.length > 0 ? zooms : undefined, zooms.length === 1 ? 'zoom' : 'zooms'),
    ...(a.views ? ['face and screen'] : []), ...(a.camera_moves ? ['camera'] : []), ...(a.captions ? ['captions'] : []), ...n(tops.length > 0 ? tops : undefined, tops.length === 1 ? 'picture on top' : 'pictures on top'), ...n(texts.length > 0 ? texts : undefined, texts.length === 1 ? 'text' : 'texts'), ...n(marks.length > 0 ? marks : undefined, marks.length === 1 ? 'mark' : 'marks'), ...(a.style ? ['style'] : []), ...(a.chapters ? ['chapters'] : []), ...n(a.comments, a.comments?.length === 1 ? 'comment answered' : 'comments answered'), ...(a.look ? ['look'] : []), ...(a.behavior ? ['movement and sound'] : [])
  ].join(', ')
}

