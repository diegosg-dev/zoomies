import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../media', () => ({ mediaUrlFor: (p: string) => p }))
import { App } from '../../cli/app'
import { AGENT_FILE, type AgentContent } from '../../shared/ai/wire'
import type { Preference } from '../../shared/ai/preferences'
import { problemsOf } from '../../shared/ai/schema'
import { toolOf, type ToolName } from '../../shared/ai/tools'
import type { StillsRequest } from '../../shared/engineApi'
import type { EditorFocus, ExportResult, LibraryItem } from '../../shared/ipc'
import { changePlans, noPlans, planFilmed, type PlanList } from '../../shared/plans'
import type { RecordingMeta } from '../../shared/recording/io'
import { sanitizeProject } from '../../shared/recording/project'
import { defaultProjectFile, type ProjectFile, type TimeRange } from '../../shared/recording/types'
import { AgentPipe } from './pipe'
import { AgentService, type AgentHost, type UndoStep } from './service'
import { agyArgs, agyMcpConfig, agySettings, claudeArgs, commandFile, findAgy, findClaude, mcpConfig } from './setup'

const DIR = join('recordings', 'rec-1')
let project: ProjectFile
let notes: string[]
let told: string[]
let asked: StillsRequest[]
let host: AgentHost
let waits: TimeRange[] = []
let shorts: ProjectFile[] = []
let finish: (r: ExportResult) => void
let wanted: unknown = null
let focus: EditorFocus | null
let cancelExport: () => void
let finishImport: () => void
/** the file in the recording's folder */
let steps: string
/** what was copied into the recording's folder for an edit */
let copies: string[]
let topicText: string
let planned: PlanList
let planIds: number
let likes: Preference[]
/** what the program left behind, as in the recording's folder */
let left: string
let saved: string[]
let usual: string | null
const meta = (): RecordingMeta => ({
  manifest: {
    version: 1, app: 'zoomies', createdAt: '2026-12-24T10:00:00Z', durationSec: 60, screen: { width: 2880, height: 1800, scaleFactor: 1.5 },
    files: { video: 'video.mp4', micAudio: 'mic.wav', systemAudio: null, webcam: null, events: 'events.json' }
  },
  events: { version: 1, clock: 'seconds-since-record-start', events: [{ t: 20, type: 'click', x: 300, y: 200, button: 'left' }] },
  project
})
let service: AgentService
const call = (tool: ToolName, args: Record<string, unknown> = {}) => service.call({ tool, args, by: 'Claude Code' })
const said = async (made: Promise<AgentContent[]>): Promise<string> => (await made).map((c) => (c.type === 'text' ? c.text : '[picture]')).join('\n')

beforeEach(() => {
  project = defaultProjectFile()
  notes = []
  copies = []
  topicText = ''
  planned = noPlans()
  planIds = 0
  likes = []
  left = 'null'
  told = []
  saved = ['Tutorials']
  usual = null
  waits = []
  shorts = []
  asked = []
  focus = null
  steps = '[]'
  cancelExport = () => undefined
  host = {
    recordings: async () => [{ dir: DIR, manifest: meta().manifest, title: 'Mine', poster: null, videoSec: null } as unknown as LibraryItem],
    openDir: () => DIR,
    focus: () => focus,
    cancelExport: async () => cancelExport(),
    undoSteps: async () => JSON.parse(steps) as unknown,
    saveUndoSteps: async (_dir, s) => void (steps = JSON.stringify(s)),
    read: async (name) => {
      if (name !== 'rec-1') throw new Error(`no ${name}`)
      return { dir: DIR, meta: meta() }
    },
    show: async () => undefined,
    silences: async () => [{ start: 5, end: 8 }],
    sounds: async () => null,
    waits: async () => waits,
    makeShort: async (dir, _meta, short) => {
      shorts.push(short)
      return `${dir}-short-${shorts.length}`
    },
    change: async (_dir, act, note) => {
      project = sanitizeProject(act(project))
      notes.push(note)
      return project
    },
    media: () => ({ folder: '', video: 'v', micAudio: null, systemAudio: null, webcam: null }),
    stills: async (req) => {
      asked.push(req)
      if (!req.software && asked.length === 1 && req.at[0] === 13) throw new Error('graphics driver')
      return req.at.map(() => new Uint8Array([0xff, 0xd8]))
    },
    busy: () => null,
    captionsDownloadBytes: () => 0,
    adopt: async (_dir, path) => {
      if (!path.endsWith('.png')) throw new Error(`There is no file "${path}".`)
      copies.push('overlay-1.png')
      return { file: 'overlay-1.png', kind: 'image', width: 800, height: 400 }
    },
    forget: async (_dir, file) => void (copies = copies.filter((c) => c !== file)),
    plans: () => planned,
    changePlans: async (ask, by) => {
      const made = changePlans(planned, ask, by, () => `video-${planned.plans.length + ++planIds}`)
      planned = made.list
      return made
    },
    topics: () => topicText,
    saveTopics: async (t) => void (topicText = t),
    preferences: () => likes,
    savePreferences: (all) => void (likes = all),
    left: async () => JSON.parse(left) as unknown,
    saveLeft: async (_dir, l) => void (left = JSON.stringify(l)),
    levels: async () => ({ levels: Array.from({ length: 600 }, (_, i) => (i < 300 ? -20 : -30)), timeOf: (i) => i / 10 }),
    said: async () => project.captions?.segments ?? null,
    makeVersion: async (dir) => `${dir}-version-1`,
    importVideo: async (path, _title, onProgress, signal) => {
      onProgress(0.25)
      await new Promise((ok, no) => {
        finishImport = () => ok(undefined)
        signal.addEventListener('abort', () => no(new Error('aborted')))
      })
      if (!path.endsWith('.mp4')) throw new Error('no video')
      return DIR
    },
    savePicture: async (_meta, at) => join('videos', `Mine at ${at}.jpg`),
    usualStyle: () => usual,
    saveStyle: async (_dir, _meta, name) => void saved.push(name),
    setUsualStyle: (name) => void (usual = name),
    removeStyle: async (name) => void (saved = saved.filter((s) => s !== name)),
    styles: () => saved,
    style: async (_dir, name) => {
      if (name !== 'Tutorials') throw new Error(`There is no style "${name}"; there is "Tutorials".`)
      copies.push('background-1.png')
      return { background: { color: '#112233', paddingPx: 10, cornerRadiusPx: 5, backdrop: 'image', image: 'background-1.png' }, aspect: '1:1' }
    },
    captions: async (_d, m) => sanitizeProject({ ...m.project, captions: { enabled: true, segments: [{ id: 'cap-0', startSec: 1, endSec: 2, text: 'Hi', words: null }] } }),
    export: (_d, options, onProgress) => new Promise((ok, no) => {
      wanted = options
      onProgress(0.4)
      finish = ok
      cancelExport = () => no(new Error('Export cancelled'))
    }),
    tell: (m) => told.push(m)
  }
  service = new AgentService(host, 50)
})

describe('AgentService', () => {
  it('reads the open recording, or says that none is open', async () => {
    const text = await said(call('get_recording'))
    const o = JSON.parse(text) as Record<string, any>
    expect(o).toMatchObject({ recording: 'rec-1', open_in_zoomies: true, finished_video_seconds: 57, cuts: [{ start: 5, end: 8, by: 'silence' }], clicks: [{ t: 20, x: 300, y: 200 }] })
    expect(o.speech).toContain('make_captions')
    expect(o.zooms[0]).toMatchObject({ id: 'auto-0', x: 300, y: 200 })
    expect(JSON.parse(await said(call('get_recording', { from: 30 })))).toMatchObject({ cuts: [], zooms: [], clicks: [] })
    host.openDir = () => null
    await expect(call('get_recording')).rejects.toThrow('No recording is open')
    expect(await said(call('list_recordings'))).toContain('"rec-1"')
  })

  it('gives a long recording in parts that fit together', async () => {
    const segments = Array.from({ length: 3000 }, (_, i) => ({ id: `cap-${i}`, startSec: i * 0.02, endSec: i * 0.02 + 0.01, text: 'some words that were said', words: null }))
    project = { ...project, captions: { enabled: true, segments } }
    const seen = new Set<string>()
    for (let from: number | undefined = 0; from !== undefined; ) {
      const answer = await said(call('get_recording', { from }))
      expect(answer.length).toBeLessThanOrEqual(50_000)
      const o = JSON.parse(answer) as { note?: string; speech: Array<{ id: string }> }
      o.speech.forEach((s) => seen.add(s.id))
      from = o.note ? Number(/from: (\d+)/.exec(o.note)![1]) : undefined
    }
    expect(seen.size).toBe(3000)
  })

  it('shows the video, says where a moment is in it, and helps to find x and y', async () => {
    const made = await call('look', { at: [30, 6] })
    expect(made.map((c) => c.type)).toEqual(['text', 'image', 'text', 'image'])
    expect(await said(Promise.resolve(made))).toBe('At 6 s: this moment is cut out and not in the video\n[picture]\nAt 30 s: 27 s into the finished video\n[picture]')
    expect(asked[0]).toMatchObject({ at: [6, 30], raw: false, out: { width: 1400 }, cuts: [{ start: 5, end: 8 }] })
    expect(await said(call('look', { at: [1], raw: true }))).toContain('multiply places in this picture by 2.057')
    expect((await call('look')).filter((c) => c.type === 'image')).toHaveLength(6)
    await expect(call('look', { at: [70] })).rejects.toThrow('ends at 60 s')
  })

  it('goes on without the graphics card when that fails', async () => {
    expect(await call('look', { at: [13] })).toHaveLength(2)
    expect(asked.map((a) => a.software)).toEqual([false, true])
  })

  it('edits, tells the user who did what, and takes back only its own work', async () => {
    expect(await said(call('edit', { cut: [{ start: 30, end: 40 }], look: { title: 'T' } }))).toContain('Done: 1 part cut out, title. The finished video is now 47 s long.')
    await call('edit', { cut: [{ start: 50, end: 51 }] })
    expect(notes).toEqual(['Claude Code: 1 cut, look', 'Claude Code: 1 cut'])
    expect(await said(call('undo'))).toContain('1 earlier ones')
    expect(project.cuts).toEqual([{ start: 30, end: 40 }])
    project = { ...project, title: 'by the user' }
    await expect(call('undo')).rejects.toThrow('changed after your last edit')
    expect(project.title).toBe('by the user')
  })

  it('can still undo after a restart, and only puts back what it changed', async () => {
    project = { ...project, title: 'Mine', cuts: [{ start: 1, end: 2 }] }
    const before = project
    await call('edit', { cut: [{ start: 30, end: 40 }], behavior: { zoom_stay: 4 } })
    expect(Object.keys((JSON.parse(steps) as UndoStep[])[0]!.before)).toEqual(['cuts'])
    service = new AgentService(host, 50)
    await call('undo')
    expect(project).toEqual(before)
    await expect(call('undo')).rejects.toThrow('no edit of yours')
    steps = '{"not": "a list"}'
    await expect(call('undo')).rejects.toThrow('no edit of yours')
  })

  it('tells what the user changed by hand since, and which comments are open', async () => {
    const read = async () => JSON.parse(await said(call('get_recording'))) as { changed_by_user?: unknown; comments?: unknown }
    project = { ...project, title: 'By hand, before anything' }
    expect((await read()).changed_by_user).toBeUndefined()
    await call('edit', { cut: [{ start: 30, end: 40 }] })
    expect((await read()).changed_by_user).toBeUndefined()

    project = { ...project, title: 'Better', cuts: [{ start: 30, end: 35 }], comments: [{ id: 'c-1', start: 12, end: 14, text: 'Say hello?' }, { id: 'c-2', start: 50, text: 'Too fast' }] }
    expect(await read()).toMatchObject({
      changed_by_user: { since_your_last_edit: ['brought back 35 to 40 s', 'look: title from By hand, before anything to Better'] },
      comments: [{ id: 'c-1', start: 12, end: 14, text: 'Say hello?' }, { id: 'c-2', start: 50, text: 'Too fast' }]
    })
    await expect(call('edit', { comments: [{ id: 'c-9', answer: 'x' }] })).rejects.toThrow('there is c-1, c-2')
    await call('edit', { comments: [{ id: 'c-1', answer: 'It does now.' }], look: { padding: 60 } })
    expect(notes.at(-1)).toBe('Claude Code: 1 comment answered, look')
    // still known in the next round
    expect((await read()).changed_by_user).toEqual({ earlier: ['brought back 35 to 40 s', 'look: title from By hand, before anything to Better'] })

    // a comment that was written meanwhile is no reason against undo, and stays; the answer goes
    project = { ...project, comments: [...project.comments!, { id: 'c-3', start: 55, text: 'New' }] }
    await call('undo')
    expect(project.background.paddingPx).toBe(48)
    expect(project.comments).toEqual([{ id: 'c-1', start: 12, end: 14, text: 'Say hello?' }, { id: 'c-2', start: 50, text: 'Too fast' }, { id: 'c-3', start: 55, text: 'New' }])
    left = '{"project": 7}'
    expect((await read()).changed_by_user).toBeUndefined()
  })

  it('notes what the user likes, and says so', async () => {
    expect(await said(call('preferences'))).toBe('Nothing is noted yet.')
    likes = [{ id: 'like-1', text: 'Never cut my greeting' }]
    await call('preferences', { add: ['Calm zooms', 'never cut my greeting.'] })
    expect(likes).toEqual([{ id: 'like-1', text: 'Never cut my greeting' }, { id: 'like-2', text: 'Calm zooms', by: 'Claude Code' }])
    expect(told).toEqual(['Claude Code noted “Calm zooms” for every video.'])
    expect(JSON.parse(await said(call('get_recording'))).preferences).toEqual([{ id: 'like-1', text: 'Never cut my greeting' }, { id: 'like-2', text: 'Calm zooms' }])
    await expect(call('preferences', { remove: ['like-7'], add: ['x'] })).rejects.toThrow('there is like-1, like-2')
    expect(likes).toHaveLength(2)
  })

  it('knows what the user is looking at', async () => {
    const user = async () => (JSON.parse(await said(call('get_recording'))) as { user?: unknown }).user
    expect(await user()).toBeUndefined()
    focus = { dir: DIR, at: 12.3456, playing: false, selected: null }
    expect(await user()).toEqual({ playhead: 12.35, selected: 'nothing' })
    focus = { ...focus, playing: true, selected: { kind: 'zoom', id: 'auto-0', start: 18.123, end: 24 } }
    expect(await user()).toEqual({ playhead: 12.35, playing: true, selected: { kind: 'zoom', id: 'auto-0', start: 18.12, end: 24 } })
  })

  it('takes the user to a moment', async () => {
    const went: unknown[] = []
    host.show = async (...a) => void went.push(a)
    await call('open_recording', { recording: 'rec-1' }) // is open already
    expect(await said(call('open_recording', { recording: 'rec-1', at: 20 }))).toBe('rec-1 is open in Zoomies at 20 s.')
    expect(went).toEqual([[DIR, 20]])
    await expect(call('open_recording', { recording: 'rec-1', at: 99 })).rejects.toThrow('ends at 60 s')
  })

  it('shows how a cut and a zoom move, on one sheet each', async () => {
    host.stills = async (req) => {
      asked.push(req)
      return req.columns ? [new Uint8Array([1])] : req.at.map(() => new Uint8Array([2]))
    }
    const made = await call('look', { across: [6, 20] })
    expect(made.map((c) => c.type)).toEqual(['text', 'image', 'text', 'image'])
    expect(asked).toHaveLength(2)
    // the cut from 5 to 8 s lies between the fourth and the fifth picture
    expect(asked[0]!.at.map((t) => Math.round(t * 100) / 100)).toEqual([4, 4.3, 4.6, 4.9, 8.1, 8.4, 8.7, 9])
    expect(asked[0]).toMatchObject({ columns: 4, out: { width: 392 } })
    const [about, , zoom] = made as Array<{ text: string }>
    expect(about!.text).toContain('the cut from 5 to 8 s, 5 s into the finished video')
    expect(about!.text).toContain('5: 5.1 s, from 8.1 s of the recording, zoom 1')
    expect(zoom!.text).toMatch(/zoom 1\.\d/)
    // at the very beginning there is nothing before
    await call('look', { across: [0] })
    expect(asked.at(-1)!.at).toHaveLength(4)
    expect((await call('look', { at: [30], across: [6] })).filter((c) => c.type === 'image')).toHaveLength(2)
    await expect(call('look', { across: [6], raw: true })).rejects.toThrow('use at with raw')
    await expect(call('look', { across: [61] })).rejects.toThrow('ends at 60 s')
  })

  it('gives the settings in the words that edit takes', async () => {
    const { look, behavior } = JSON.parse(await said(call('get_recording'))) as { look: Record<string, unknown>; behavior: Record<string, unknown> }
    expect(problemsOf(toolOf('edit')!.inputSchema, { look, behavior })).toEqual([])
    expect(look).toMatchObject({ aspect: '16:9', wallpaper: 'ember', padding: 48, highlight_clicks: true })
    expect(behavior).toMatchObject({ cut_silences: true, zoom_stay: 2.5, speed: 'normal' })
  })

  it('puts files on top and uses saved styles, and keeps no copy when an edit is refused', async () => {
    const read = JSON.parse(await said(call('get_recording'))) as Record<string, unknown>
    expect(read.styles).toEqual(['Tutorials'])
    expect(read.overlays).toBeUndefined()

    await expect(call('edit', { add_overlays: [{ file: '/home/me/chart.png', start: 4 }], remove_zooms: ['nothing'] })).rejects.toThrow('there is no zoom')
    await expect(call('edit', { style: 'Tutorials', add_overlays: [{ file: '/home/me/none.gif', start: 4 }] })).rejects.toThrow('There is no file')
    await expect(call('edit', { style: 'Mine', add_overlays: [{ file: '/home/me/chart.png', start: 4 }] })).rejects.toThrow('there is "Tutorials"')
    expect(copies).toEqual([])
    expect(project).toEqual(defaultProjectFile())

    await call('edit', { style: 'Tutorials', add_overlays: [{ file: '/home/me/chart.png', start: 4, x: 0.7, width: 0.5 }] })
    expect(notes.at(-1)).toContain('1 picture on top, style')
    expect(project).toMatchObject({ aspect: '1:1', background: { image: 'background-1.png' }, overlays: [{ id: 'top-1', start: 4, end: 8, file: 'overlay-1.png' }] })
    expect(copies).toEqual(['overlay-1.png', 'background-1.png'])
    expect((JSON.parse(await said(call('get_recording'))) as { overlays: unknown }).overlays).toEqual([
      { id: 'top-1', start: 4, end: 8, file: 'overlay-1.png', kind: 'image', x: 0.7, y: 0.5, width: 0.5 }
    ])
    await call('undo')
    expect(project).toEqual(defaultProjectFile())
  })
  it('reads and writes the list of topics, and gives the old one back', async () => {
    expect(await said(call('topics'))).toBe('The list is empty.')
    expect(await said(call('topics', { write: 'Welcome\n  say hello\nThe editor' }))).toBe('The list has 2 topics now: Welcome | The editor.')
    expect(told).toEqual(['Claude Code wrote your list of topics.'])
    expect(await said(call('topics'))).toBe('Welcome\n  say hello\nThe editor')
    expect(await said(call('topics', { write: 'Only this' }))).toContain('It replaced this, in case the user wants it back:\nWelcome\n  say hello')
  })

  it('takes ideas for videos, works on them, and never loses what was there', async () => {
    expect(await said(call('video_plans'))).toBe('No videos are planned yet.')
    const made = await said(call('plan_videos', { add: [{ title: 'Ten keys', idea: 'For beginners', topics: 'Hook\n  why\nThe keys' }, { title: 'My desk' }] }))
    expect(made).toContain('No plan is next yet.')
    expect(told).toEqual(['Claude Code added “Ten keys”, added “My desk” in your planned videos.'])
    const [keys, desk] = planned.plans
    expect(made).toContain(keys!.id)
    expect(keys).toMatchObject({ state: 'idea', by: 'Claude Code' })
    expect(JSON.parse(await said(call('video_plans')))).toEqual({ plans: [
      { id: keys!.id, title: 'Ten keys', state: 'idea', suggested_by: 'Claude Code', idea: 'For beginners', topics: 2 },
      { id: desk!.id, title: 'My desk', state: 'idea', suggested_by: 'Claude Code', topics: 0 }
    ] })
    await expect(call('plan_videos', { add: [{ title: 'ten keys' }] })).rejects.toThrow(`is there already as ${keys!.id}; use change`)
    const changed = await said(call('plan_videos', { change: [{ id: keys!.id, topics: 'Only this' }], film_next: keys!.id }))
    expect(changed).toContain(`Filmed next: Ten keys (${keys!.id})`)
    expect(changed).toContain(JSON.stringify('Hook\n  why\nThe keys'))
    expect(await said(call('video_plans', { plan: keys!.id }))).toContain('Its topics:\nOnly this')
    expect(await said(call('video_plans', { state: 'filmed' }))).toBe('No plan is filmed now.')
    await expect(call('video_plans', { plan: 'x' })).rejects.toThrow('There is no plan "x"')
    await expect(call('plan_videos', { remove: [desk!.id, 'x'] })).rejects.toThrow('there is no plan "x"')
    const removed = await said(call('plan_videos', { remove: [keys!.id] }))
    expect(removed).toContain('No plan is next yet.')
    expect(removed).toContain('"idea":"For beginners","topics":"Only this"')
    expect(told.at(-1)).toBe('Claude Code removed “Ten keys” in your planned videos.')
    expect(planned.plans.map((p) => p.id)).toEqual([desk!.id])
  })

  it('knows what a recording was meant to be', async () => {
    await call('plan_videos', { add: [{ title: 'Ten keys', idea: 'For beginners', topics: 'Hook\nThe keys' }] })
    const { id } = planned.plans[0]!
    planned = planFilmed(planned, id, 'rec-1')
    expect(JSON.parse(await said(call('get_recording'))).plan).toEqual({ id, title: 'Ten keys', idea: 'For beginners', topics: ['Hook', 'The keys'] })
  })

  it('stops an export or captions, and says so', async () => {
    expect(await said(call('cancel_job'))).toBe('Nothing is running.')
    await call('export')
    expect(await said(call('cancel_job'))).toBe('Stopped: the export of rec-1.')
    expect(await said(call('check_job'))).toBe('Stopped: the export of rec-1.')
    host.captions = (_d, _m, _p, signal) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(new Error('aborted'))))
    await call('make_captions')
    expect(await said(call('cancel_job'))).toBe('Stopped: the captions of rec-1.')
    expect(project.captions).toBeUndefined()
  })

  it('makes a short that leaves the long video alone, and can work on it', async () => {
    const made = await said(call('make_short', { title: ' Best part ', parts: [{ start: 1, end: 5 }, { start: 8, end: 11 }] }))
    expect(made).toContain('Made rec-1-short-1, 7 s long')
    expect(shorts[0]).toMatchObject({ title: 'Best part', aspect: '9:16', trim: { start: 1, end: 11 } })
    expect(project).toEqual(defaultProjectFile())
    expect(told.at(-1)).toContain('made a short: Best part')
    await expect(call('make_short', { title: 'x', parts: [{ start: 1, end: 2 }] })).rejects.toThrow('3 to 180 s')
    await expect(call('make_short', { title: ' ', parts: [{ start: 9, end: 2 }] })).rejects.toThrow(/parts\[0\][\s\S]*title/)
    expect(shorts).toHaveLength(1)
  })

  const spoken = (id: string, start: number, text: string) => {
    const all = text.split(' ')
    return { id, startSec: start, endSec: start + all.length * 0.5, text, words: all.map((t, i) => ({ text: t, startSec: start + i * 0.5, endSec: start + i * 0.5 + 0.4 })) }
  }

  it('finds what was said, and says what it could not search', async () => {
    expect(await said(call('search', { text: 'export' }))).toContain('nobody has listened to them yet (make_captions does): rec-1')
    project = { ...project, captions: { enabled: true, segments: [spoken('cap-0', 10, 'Now we export the video'), spoken('cap-1', 20, 'And that is all')] } }
    expect(JSON.parse(await said(call('search', { text: 'exp video' })))).toMatchObject({ found: [{ recording: 'rec-1', start: 10, end: 12.5, text: 'Now we export the video' }] })
    expect(await said(call('search', { text: 'nothing like it', recording: 'rec-1' }))).toBe('Nobody says that.')
  })

  it('hears how it was said, take by take', async () => {
    await expect(call('listen')).rejects.toThrow('make_captions')
    project = { ...project, captions: { enabled: true, segments: [spoken('cap-0', 10, 'today we will build a small house'), spoken('cap-1', 20, 'and then we paint it'), spoken('cap-2', 40, 'today we will build a small house')] } }
    const o = JSON.parse(await said(call('listen'))) as { lines: Array<Record<string, unknown>>; takes: Array<{ first: Record<string, unknown>; again: Record<string, unknown> }> }
    expect(o.lines.map((l) => [l.id, l.loudness])).toEqual([['cap-0', 0], ['cap-1', 0], ['cap-2', -10]])
    expect(o.takes).toMatchObject([{ first: { start: 10 }, again: { start: 40, loudness: -10 } }])
  })

  it('shows an edit before it is made, and changes nothing', async () => {
    const before = project
    const text = await said(call('look', { at: [30], try: { cut: [{ start: 20, end: 25 }], add_texts: [{ start: 28, end: 33, text: 'Look here' }] } }))
    expect(text).toContain('Only tried, nothing is changed.')
    expect(text).toContain('At 30 s: 22 s into the finished video')
    expect(asked[0]!.meta.project.texts).toMatchObject([{ text: 'Look here' }])
    expect(project).toBe(before)
    await expect(call('look', { at: [30], try: { style: 'Tutorials' } })).rejects.toThrow('try.style: this cannot be tried')
    await expect(call('look', { at: [30], try: { zoom: 3 } })).rejects.toThrow('try.zoom')
    await expect(call('look', { at: [30], raw: true, try: {} })).rejects.toThrow('raw')
  })

  it('saves a picture at the size of the video, with edits only for the picture', async () => {
    expect(await said(call('save_picture', { at: 30, try: { add_texts: [{ start: 29, end: 32, text: 'New' }] } }))).toMatch(/^Saved .*Mine at 30\.jpg \(\d+ x \d+\)\./)
    expect(asked[0]).toMatchObject({ at: [30], best: true, raw: false })
    expect(project.texts).toBeUndefined()
    await expect(call('save_picture', { at: 61 })).rejects.toThrow('ends at 60 s')
  })

  it('makes a version, saves styles, and imports a video that can be stopped', async () => {
    expect(await said(call('make_version', { title: 'Calmer' }))).toContain('Made rec-1-version-1.')
    expect(await said(call('styles', { save: 'Calm', for_new: 'Calm', remove: 'Tutorials' }))).toMatch(/deleted the style “Tutorials”\.[^]*"styles": \["Calm"\],[^]*"for_new_recordings": "Calm"/)
    await expect(call('styles', { remove: 'Tutorials' })).rejects.toThrow('there is Calm')
    expect(await said(call('import_video', { file: '/v/phone.mp4' }))).toContain('25%')
    await expect(call('import_video', { file: '/v/other.mp4' })).rejects.toThrow()
    finishImport()
    await vi.waitFor(async () => expect(await said(call('check_job'))).toContain('Made rec-1 out of it: 60 s, 2880 x 1800, with sound.'))
    await call('import_video', { file: '/v/phone.mp4' })
    expect(await said(call('cancel_job'))).toMatch(/stop|cancel/i)
  })

  it('finds waiting, speeds it up, and shows it with what is hidden', async () => {
    waits = [{ start: 9, end: 13 }]
    expect(await said(call('check_video'))).toContain('9 s, waiting: 9 s to 13 s: nobody speaks')
    await call('edit', { speeds: [{ start: 9, end: 13, rate: 4 }], hide: [{ x: 1, y: 2, w: 30, h: 40, start: 0, end: 4 }] })
    const now = JSON.parse(await said(call('get_recording'))) as Record<string, unknown>
    expect([now.speeds, now.hidden]).toEqual([[{ start: 9, end: 13, rate: 4 }], [{ id: 'hide-1', start: 0, end: 4, x: 1, y: 2, w: 30, h: 40 }]])
    await call('look', { at: [2] })
    expect(asked.at(-1)!.speeds).toEqual([{ start: 9, end: 13, rate: 4 }])
    await call('undo')
    expect(project).toEqual(defaultProjectFile())
  })

  it('refuses what is not in the list before anything happens', async () => {
    await expect(call('edit', { cut: [{ start: 1 }] })).rejects.toThrow('cut[0].end: missing')
    await expect(call('delete' as ToolName)).rejects.toThrow('no tool')
    expect(notes).toEqual([])
  })

  it('asks before a download, then makes captions that can be undone', async () => {
    host.captionsDownloadBytes = () => 574e6
    await expect(call('make_captions')).rejects.toThrow('574 MB')
    expect(await said(call('make_captions', { download: true }))).toContain('1 sentences')
    expect(project.captions!.segments[0]!.text).toBe('Hi')
    await call('undo')
    expect(project.captions).toBeUndefined()
  })

  it('exports in the background, one at a time', async () => {
    await expect(call('export', { size: 999 })).rejects.toThrow('720, 1080, 1440')
    expect(await said(call('export', { steady: true }))).toContain('Still working on the export of rec-1: 40%')
    expect(wanted).toEqual({ size: 1080, fps: 60, steady: true })
    await expect(call('make_captions')).rejects.toThrow('still busy with the export')
    finish({ outPath: 'C:\\v.mp4', srtPath: null, chapters: '0:00 Hello', bytes: 5e6 })
    expect(await said(call('check_job'))).toBe('The video is ready: C:\\v.mp4 (5.0 MB)\nChapters for the description:\n0:00 Hello')
    expect(told).toEqual(['Claude Code is exporting the video.', 'The video is ready.'])
  })

  it('keeps away from a recording or a stream that is running', async () => {
    host.busy = () => 'The user is recording right now.'
    for (const tool of ['look', 'make_captions', 'export'] as const) await expect(call(tool)).rejects.toThrow('recording right now')
  })
})

describe('the way from the command to the app', () => {
  let home: string
  let pipe: AgentPipe
  const write = (exe = 'missing-program'): void => writeFileSync(join(home, AGENT_FILE), JSON.stringify({ pipe: pipe.path, exe, args: [] }))
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'zoomies-agent-'))
    pipe = new AgentPipe(home, (r) => service.call(r))
    await pipe.listen()
  })
  afterEach(() => {
    pipe.close()
    rmSync(home, { recursive: true, force: true })
  })

  it('carries answers and reasons, several at once', async () => {
    write()
    const app = new App(home)
    const [a, b, c] = await Promise.allSettled([app.call('get_recording', {}, 'x'), app.call('undo', {}, 'x'), app.call('look', { at: [1, 2] }, 'x')])
    expect(a).toMatchObject({ status: 'fulfilled', value: [{ type: 'text' }] })
    expect(b).toMatchObject({ status: 'rejected', reason: { message: 'There is no edit of yours to take back.' } })
    expect(c.status === 'fulfilled' && c.value).toHaveLength(4)
    app.close()
  })

  it('says so when Zoomies is not there, cannot start, or is closed in between', async () => {
    await expect(new App(home).call('undo', {}, 'x')).rejects.toThrow('Start it once')
    write()
    host.stills = () => new Promise(() => undefined)
    const app = new App(home)
    const looking = app.call('look', {}, 'x')
    looking.catch(() => undefined)
    await vi.waitFor(() => expect(pipe['open'].size).toBe(1))
    pipe.close()
    await expect(looking).rejects.toThrow('Zoomies was closed')
    await expect(app.call('undo', {}, 'x')).rejects.toThrow('did not start')
  })
})

describe('the setup', () => {
  const launch = { exe: 'C:\\Users\\Zoë\\AppData\\Local\\Programs\\zoomies\\Zoomies.exe', script: 'D:\\100%\\cli.js', home: 'C:\\Users\\Zoë\\AppData\\Roaming\\zoomies' }
  const env = { LOCALAPPDATA: 'C:\\Users\\Zoë\\AppData\\Local', USERPROFILE: 'C:\\Users\\Zoë' }
  it('writes a batch file that only has plain letters', () => {
    expect(commandFile(launch, env, true).split('\r\n')[3]).toBe('"%LOCALAPPDATA%\\Programs\\zoomies\\Zoomies.exe" "D:\\100%%\\cli.js" --home "%USERPROFILE%\\AppData\\Roaming\\zoomies" %*')
  })
  it('starts the same thing for Claude Code, Antigravity and other programs', () => {
    const { command, args, env: vars } = (JSON.parse(mcpConfig(launch)) as { mcpServers: { zoomies: { command: string; args: string[]; env: object } } }).mcpServers.zoomies
    expect(claudeArgs(launch).slice(claudeArgs(launch).indexOf('--') + 1)).toEqual([command, ...args])
    expect(agyArgs(launch).slice(agyArgs(launch).indexOf('--') + 1)).toEqual([command, ...args])
    expect(agyArgs(launch).slice(0, agyArgs(launch).indexOf('--'))).toEqual(['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', 'zoomies'])
    expect(vars).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
    const agyEditor = (JSON.parse(agyMcpConfig(launch, 'rec-1')) as { mcpServers: { zoomies_editor: { args: string[]; tools: Record<string, { eager: boolean }> } } }).mcpServers.zoomies_editor
    expect(agyEditor.args.slice(-2)).toEqual(['--only', 'rec-1'])
    expect(agyEditor.tools.edit).toEqual({ eager: true })
    const agyCfg = JSON.parse(agySettings('/tmp/assistant')) as { trustedWorkspaces: string[]; permissions: { allow: string[]; deny: string[] } }
    expect(agyCfg.trustedWorkspaces).toEqual(['/tmp/assistant'])
    expect(agyCfg.permissions.allow).toEqual(['mcp(zoomies_editor/*)'])
    expect(agyCfg.permissions.deny).toContain('mcp(zoomies/*)')
  })
  it('looks for Claude Code and Antigravity beyond the PATH', () => {
    expect(findClaude({ PATH: '' }, (p) => /\.local[\\/]bin[\\/]claude(\.exe)?$/.test(String(p)))).toMatch(/claude/)
    expect(findClaude({ PATH: 'x' }, () => false)).toBeNull()
    expect(findAgy({ PATH: '' }, (p) => /\.local[\\/]bin[\\/]agy(\.exe)?$/.test(String(p)))).toMatch(/agy/)
    expect(findAgy({ PATH: '', LOCALAPPDATA: 'C:\\Users\\Me\\AppData\\Local' }, (p) => /agy[\\/]bin[\\/]agy(\.exe)?$/.test(String(p)))).toMatch(/agy/)
    expect(findAgy({ PATH: 'x' }, () => false)).toBeNull()
  })
})
