import { basename } from 'node:path'
import { applyEdit, type EditRequest } from '../../shared/ai/apply'
import { overviewOf, type Overview } from '../../shared/ai/overview'
import { problemsOf } from '../../shared/ai/schema'
import { toolOf, type ToolName } from '../../shared/ai/tools'
import type { AgentContent, AgentRequest } from '../../shared/ai/wire'
import type { CutRange } from '../../shared/audio/silence'
import type { StillsRequest } from '../../shared/engineApi'
import { effectiveTimeline } from '../../shared/edit/cuts'
import type { CaptionProgress, ExportOptions, ExportResult, LibraryItem, RecordingMedia } from '../../shared/ipc'
import type { RecordingMeta } from '../../shared/recording/io'
import type { ProjectFile, ScreenSize, TimeRange } from '../../shared/recording/types'
import { outputSize, videoSizes } from '../../shared/render/scenePlan'

/** What the service needs from the app. */
export interface AgentHost {
  recordings(): Promise<LibraryItem[]>
  /** the folder of the recording in the editor */
  openDir(): string | null
  /** read a recording; throws when there is none of that name */
  read(name: string): Promise<{ dir: string; meta: RecordingMeta }>
  show(dir: string): Promise<void>
  silences(dir: string, meta: RecordingMeta): Promise<CutRange[]>
  /** read, change and write the edits without anyone coming in between; returns what was saved */
  change(dir: string, act: (now: ProjectFile) => ProjectFile, note: string): Promise<ProjectFile>
  media(dir: string, meta: RecordingMeta): RecordingMedia
  stills(req: StillsRequest): Promise<Uint8Array[]>
  /** why nothing that needs the computer's power can run now; null = it can */
  busy(): string | null
  captionsDownloadBytes(): number
  captions(dir: string, meta: RecordingMeta, onProgress: (p: CaptionProgress) => void): Promise<ProjectFile>
  export(dir: string, options: ExportOptions, onProgress: (part: number) => void): Promise<ExportResult>
  tell(message: string, file?: string): void
}

interface Job {
  what: 'captions' | 'export'
  of: string
  state: string
  end: Promise<void>
  running: boolean
  result: string | null
  error: string | null
}

/** long enough for most, and shorter than programs wait for an answer */
const PATIENCE_MS = 45_000
/** longer side of the pictures; more is made smaller by the AI programs anyway */
const PICTURE_PX = 1400
const MOST_UNDO = 50
/** letters in one answer; Claude Code refuses more than about 25,000 tokens */
const MOST_TEXT = 50_000

const text = (t: string): AgentContent => ({ type: 'text', text: t })
const sec = (v: number): number => Math.round(v * 100) / 100
/** one line for every entry: easy to read and much shorter than indented JSON */
const rows = (o: Record<string, unknown>): string =>
  `{\n${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) =>
    ` ${JSON.stringify(k)}: ${Array.isArray(v) && v.length > 0 && typeof v[0] === 'object' ? `[\n${v.map((x) => `  ${JSON.stringify(x)}`).join(',\n')}\n ]` : JSON.stringify(v)}`).join(',\n')}\n}`

/** Does what an AI program asks for. The user stays in charge: every change shows in the editor and can be undone. */
export class AgentService {
  private readonly done = new Map<string, Array<{ before: ProjectFile; after: ProjectFile }>>()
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
      open_recording: () => this.show(name!),
      get_recording: () => this.get(name, rest),
      look: () => this.look(name, rest),
      edit: () => this.edit(name, rest as EditRequest, who),
      undo: () => this.undo(name, who),
      make_captions: () => this.captions(name, rest.download === true, who),
      export: () => this.export(name, rest, who),
      check_job: () => this.check()
    }
    return work[known.name]()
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

  private async show(name: string): Promise<AgentContent[]> {
    const { dir } = await this.host.read(name)
    if (this.host.openDir() !== dir) await this.host.show(dir)
    return [text(`${name} is open in Zoomies.`)]
  }

  private async get(name: string | undefined, { from = 0, to = Infinity, words = false }: { from?: number; to?: number; words?: boolean }): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const o = overviewOf(meta, await this.host.silences(dir, meta))
    let end = Math.min(to, o.recordingSec)
    let made = this.describe(dir, meta, o, from, end, words)
    // an hour of talking is more than an AI program takes at once
    while (made.length > MOST_TEXT && end - from > 10) {
      end = Math.floor(from + (end - from) * Math.min(0.9, MOST_TEXT / made.length))
      made = this.describe(dir, meta, o, from, end, words, `This is only what happens until ${end} s, or it would be too much at once. Go on with from: ${end}.`)
    }
    return [text(made)]
  }

  private describe(dir: string, meta: RecordingMeta, o: Overview, from: number, to: number, words: boolean, note?: string): string {
    const within = <T extends TimeRange>(all: T[]): T[] => all.filter((r) => r.end >= from && r.start <= to)
    const { files } = meta.manifest
    const { background, aspect, motion, cursor, audio, webcamBubble, autoZoom, autoViews, cutSilences, zoomStrength, captions } = meta.project
    return rows({
      note, recording: basename(dir), title: o.title ?? undefined, open_in_zoomies: this.host.openDir() === dir,
      screen: o.screen, recording_seconds: o.recordingSec, finished_video_seconds: o.finishedSec,
      has: { voice: files.micAudio !== null, computer_sound: files.systemAudio !== null, camera: files.webcam !== null },
      settings: { aspect: aspect ?? '16:9', background, motion, pointer: cursor, sound: audio, camera: webcamBubble, auto_zoom: autoZoom !== false, auto_views: autoViews === true, cut_silences: cutSilences !== false, zoom_strength: zoomStrength, captions: captions ? { show: captions.enabled, size: captions.size } : undefined },
      speech: captions
        ? within(captions.segments.map((s) => ({ id: s.id, start: sec(s.startSec), end: sec(s.endSec), text: s.text })))
        : files.micAudio || files.systemAudio ? 'not known yet: use make_captions' : 'the recording has no sound',
      words: words ? (o.speech?.words ?? []).filter(([a, b]) => b >= from && a <= to) : undefined,
      cuts: within(o.cuts),
      zooms: o.zooms.filter((z) => z.endSec >= from && z.startSec <= to).map(({ startSec, endSec, center, disabled, added: _, by: __, ...z }) => ({
        id: z.id, start: startSec, end: endSec, ...center, scale: z.scale, ...(disabled ? { on: false } : {}),
        ...(z.still ? { still: true } : {}), ...(z.glass ? { glass: true } : {}), ...(z.instant ? { instant: true } : {})
      })),
      views: o.views ? within(o.views) : undefined,
      clicks: o.clicks.filter(([t]) => t >= from && t <= to).map(([t, x, y]) => ({ t, x, y })),
      typing: within(o.typing), scrolling: within(o.scrolling)
    })
  }

  private async look(name: string | undefined, { at, raw = false }: { at?: number[]; raw?: boolean }): Promise<AgentContent[]> {
    this.free()
    const { dir, meta } = await this.at(name)
    const { manifest: { durationSec, screen }, project } = meta
    const timeline = effectiveTimeline(await this.host.silences(dir, meta), project, durationSec)
    const late = at?.filter((t) => t > durationSec)
    if (late?.length) throw new Error(`The recording ends at ${sec(durationSec)} s; there is nothing at ${late.join(', ')}.`)
    const length = timeline?.durationNew ?? durationSec
    const moments = [...new Set(at ?? Array.from({ length: 6 }, (_, i) => {
      const t = ((i + 0.5) / 6) * length
      return sec(timeline?.toOld(t) ?? t)
    }))].sort((a, b) => a - b)
    const out = pictureSize(screen, raw ? '16:9' : project.aspect)
    const request = { meta, media: this.host.media(dir, meta), cuts: timeline?.cuts ?? [], out, aspect: project.aspect ?? '16:9', at: moments, raw }
    const pictures = await this.host.stills({ ...request, software: false }).catch((e) => {
      console.error('pictures failed, trying again in software:', e)
      return this.host.stills({ ...request, software: true })
    })
    const factor = screen.width / out.width
    return pictures.flatMap((jpeg, i): AgentContent[] => {
      const t = moments[i]!
      const gone = timeline?.cuts.some((c) => t > c.start && t < c.end)
      const about = raw
        ? `the recorded screen; ${factor === 1 ? 'its pixels are x and y' : `multiply places in this picture by ${factor.toFixed(3)} for x and y`}`
        : gone ? 'this moment is cut out and not in the video' : `${sec(timeline?.toNew(t) ?? t)} s into the finished video`
      return [text(`At ${t} s: ${about}`), { type: 'image', data: Buffer.from(jpeg).toString('base64'), mimeType: 'image/jpeg' }]
    })
  }

  private async edit(name: string | undefined, ask: EditRequest, who: string): Promise<AgentContent[]> {
    const { dir, meta } = await this.at(name)
    const silences = await this.host.silences(dir, meta)
    let before = meta.project
    let summary = ''
    let warnings: string[] = []
    const project = await this.host.change(dir, (now) => {
      before = now
      const made = applyEdit({ ...meta, project: now }, silences, ask)
      ;({ summary, warnings } = made)
      return made.project
    }, `${who}: ${describe(ask)}`)
    this.remember(dir, before, project)
    const now = overviewOf({ ...meta, project }, silences)
    return [text([
      `Done: ${summary}. The finished video is now ${now.finishedSec} s long.`,
      ...warnings.map((w) => `Note: ${w}`),
      ...(ask.add_zooms || ask.change_zooms || ask.remove_zooms
        ? [`Zooms now: ${now.zooms.filter((z) => !z.disabled).map((z) => `${z.id} ${z.startSec}-${z.endSec} s`).join(', ') || 'none'}`] : []),
      this.host.openDir() === dir ? 'The user sees it in Zoomies.' : 'This recording is not open in Zoomies; open_recording shows it to the user.'
    ].join('\n'))]
  }

  private remember(dir: string, before: ProjectFile, after: ProjectFile): void {
    const steps = this.done.get(dir) ?? []
    steps.push({ before, after })
    this.done.set(dir, steps.slice(-MOST_UNDO))
  }

  private async undo(name: string | undefined, who: string): Promise<AgentContent[]> {
    const { dir } = await this.at(name)
    const steps = this.done.get(dir) ?? []
    const last = steps.at(-1)
    if (!last) throw new Error('There is no edit of yours to take back.')
    await this.host.change(dir, (now) => {
      if (JSON.stringify(now) !== JSON.stringify(last.after)) throw new Error('Nothing was undone: the recording was changed after your last edit, and that would be lost. Read it again and use edit.')
      return last.before
    }, `${who} took back its last change`)
    steps.pop()
    return [text(`Your last edit is taken back.${steps.length > 0 ? ` ${steps.length} earlier ones can be undone too.` : ''}`)]
  }

  // ---------- what takes longer ----------

  private free(): void {
    const why = this.host.busy()
    if (why) throw new Error(why)
  }

  private async captions(name: string | undefined, download: boolean, who: string): Promise<AgentContent[]> {
    this.free()
    const { dir, meta } = await this.at(name)
    if (!meta.manifest.files.micAudio && !meta.manifest.files.systemAudio) throw new Error('This recording has no sound.')
    const bytes = this.host.captionsDownloadBytes()
    if (bytes > 0 && !download) throw new Error(`Captions need a speech model first, a one-time download of ${Math.round(bytes / 1e6)} MB. Ask the user, then call this again with download: true.`)
    return this.start('captions', dir, async (say) => {
      const made = await this.host.captions(dir, meta, (p) => say(`${p.step === 'download' ? 'downloading the speech model' : 'listening'}, ${Math.floor(p.fraction * 100)}%`))
      let before = meta.project
      const after = await this.host.change(dir, (now) => {
        before = now
        return { ...now, captions: { ...now.captions, ...made.captions! } }
      }, `${who} made captions`)
      this.remember(dir, before, after)
      return `Captions are ready: ${made.captions!.segments.length} sentences. get_recording has them now.`
    })
  }

  private async export(name: string | undefined, { size = 1080, fps = 60 }: { size?: number; fps?: number }, who: string): Promise<AgentContent[]> {
    this.free()
    const { dir, meta } = await this.at(name)
    const sizes = videoSizes(meta.manifest.screen, meta.project.aspect).map((s) => s.short)
    if (!sizes.includes(size)) throw new Error(`size: this recording can be ${sizes.join(', ')}.`)
    if (fps !== 30 && fps !== 60) throw new Error('fps: 30 or 60.')
    return this.start('export', dir, async (say) => {
      this.host.tell(`${who} is exporting the video.`)
      const r = await this.host.export(dir, { size, fps }, (part) => say(`${Math.floor(part * 100)}%`))
      this.host.tell('The video is ready.', r.outPath)
      return `The video is ready: ${r.outPath} (${(r.bytes / 1e6).toFixed(1)} MB)${r.srtPath ? `, captions: ${r.srtPath}` : ''}`
    })
  }

  private start(what: Job['what'], dir: string, work: (say: (state: string) => void) => Promise<string>): Promise<AgentContent[]> {
    if (this.job?.running) throw new Error(`Zoomies is still busy with the ${this.job.what} of ${this.job.of} (${this.job.state}). Use check_job.`)
    const job: Job = { what, of: basename(dir), state: 'starting', running: true, result: null, error: null, end: Promise.resolve() }
    job.end = work((s) => (job.state = s)).then((r) => { job.result = r }, (e: unknown) => { job.error = e instanceof Error ? e.message : String(e) })
      .finally(() => { job.running = false })
    this.job = job
    return this.check()
  }

  private async check(): Promise<AgentContent[]> {
    const { job } = this
    if (!job) return [text('Nothing is running.')]
    let timer: NodeJS.Timeout | undefined
    await Promise.race([job.end, new Promise((r) => (timer = setTimeout(r, this.patienceMs)))])
    clearTimeout(timer)
    if (job.running) return [text(`Still working on the ${job.what} of ${job.of}: ${job.state}. Call check_job again.`)]
    if (job.error) throw new Error(`The ${job.what} of ${job.of} did not work: ${job.error}`)
    return [text(job.result!)]
  }
}

/** Shape of the video, small enough to be looked at. */
function pictureSize(screen: ScreenSize, aspect: ProjectFile['aspect']): ScreenSize {
  const full = outputSize(screen, aspect)
  return outputSize(screen, aspect, Math.min(1, PICTURE_PX / Math.max(full.width, full.height)))
}

/** For the user, in a few words. */
function describe(a: EditRequest): string {
  const n = (all: unknown[] | undefined, what: string): string[] => (all ? [`${all.length} ${what}`] : [])
  const zooms = [...(a.add_zooms ?? []), ...(a.change_zooms ?? []), ...(a.remove_zooms ?? [])]
  return [
    ...n(a.cut, 'cut'), ...n(a.restore, 'brought back'), ...(a.trim ? ['new beginning and end'] : []),
    ...n(zooms.length > 0 ? zooms : undefined, zooms.length === 1 ? 'zoom' : 'zooms'),
    ...(a.views ? ['face and screen'] : []), ...(a.captions ? ['captions'] : []), ...(a.look ? ['look'] : []), ...(a.behavior ? ['movement and sound'] : [])
  ].join(', ')
}

