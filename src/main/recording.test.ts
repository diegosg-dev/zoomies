import type { Topic } from '../shared/recorder/topics'
import type { Display } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HudState, LiveState, TopicKey, ViewKey, ZoomKey } from '../shared/ipc'
import { recordedSec } from '../shared/recorder/hudTime'
import type { UiAction } from '../shared/recorder/uiState'
import { RecordingController, type ControllerDeps, type RecordingRequest } from './recording'

const request: RecordingRequest = { source: { id: 'screen:1', kind: 'screen', name: 'Screen' }, mic: true, systemAudio: false, webcam: false }

function setup(over: { countdown?: number; startFails?: boolean; liveFails?: boolean; leader?: ControllerDeps['leader']; finished?: ControllerDeps['finished']; topics?: Topic[] } = {}) {
  const calls: string[] = []
  const reports: UiAction[] = []
  const marks: object[] = []
  let escape: (() => void) | null = null
  let zoomKey: ((key: ZoomKey) => void) | null = null
  let topicKey: ((key: TopicKey) => void) | null = null
  let viewKey: ((key: ViewKey) => void) | null = null
  let mistakeKey: (() => void) | null = null
  let live: LiveState | null = null
  let hudState: HudState | null = null
  const hud: ControllerDeps['hud'] = {
    open: async (_d, s) => { calls.push('hud'); hudState = s },
    update: (s) => (hudState = s),
    close: () => calls.push('hud closed'),
    hoveredSince: null
  }
  const session = {
    activeDir: null as string | null,
    start: vi.fn(async () => {
      if (over.startFails) throw new Error('No microphone.')
      session.activeDir = 'rec-1'
      return 'rec-1'
    }),
    stop: vi.fn(async () => { session.activeDir = null }),
    discard: vi.fn(async () => { session.activeDir = null }),
    mark: vi.fn(async (m: object) => void marks.push(m))
  }
  const c = new RecordingController({
    session: session as unknown as ControllerDeps['session'],
    countdown: { open: async () => void calls.push('numbers'), show: (n) => calls.push(`n${n}`), close: () => calls.push('numbers closed') },
    hud,
    live: { open: async (_d, _r, s) => {
      if (over.liveFails) throw new Error('no window')
      live = s
    }, update: (s) => void (live = s), input: () => undefined, close: () => void (live = null) },
    onZoomKey: (cb) => (zoomKey = cb),
    onViewKey: (cb) => (viewKey = cb),
    ...(over.leader ? { leader: over.leader } : {}),
    topics: () => over.topics ?? [],
    onTopicKey: (cb) => (topicKey = cb),
    onMistakeKey: (cb) => (mistakeKey = cb),
    ...(over.finished ? { finished: over.finished } : {}),
    displayOf: () => ({}) as Display,
    countdownSec: () => over.countdown ?? 3,
    onEscape: (cb) => (escape = cb),
    report: (a) => reports.push(a),
    stepAside: () => calls.push('aside'),
    comeBack: () => calls.push('back'),
    wait: () => new Promise((r) => setTimeout(r, 1))
  })
  const later = async (ms: number): Promise<void> => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + ms)
  }
  return { c, later, calls, reports, marks, session, hud, hudState: () => hudState!, escape: () => escape?.(), zoomKey: (key: ZoomKey = 'toggle') => zoomKey?.(key), viewKey: (key: ViewKey) => viewKey?.(key), viewKeys: () => viewKey !== null, topicKey: (key: TopicKey) => topicKey?.(key), topicKeys: () => topicKey !== null, mistakeKey: () => mistakeKey?.(), mistakeKeys: () => mistakeKey !== null, zoomKeys: () => zoomKey !== null, live: () => live, types: () => reports.map((r) => r.type) }
}

afterEach(() => void vi.restoreAllMocks())

describe('RecordingController', () => {
  it('captures during the countdown and marks where the video begins', async () => {
    const t = setup()
    await t.c.start(request)
    expect(t.calls).toEqual(['aside', 'numbers', 'n3', 'n2', 'n1', 'n0', 'hud', 'numbers closed'])
    expect(t.types()).toEqual(['reset', 'begin', 'tick', 'tick', 'tick', 'started'])
    expect(t.marks).toEqual([{ beginAtMs: expect.any(Number) }])
    expect(t.c.running).toBe(true)
  })

  it('says that it begins before anything is captured, and that it is over only afterwards', async () => {
    // Zoomies hides from captures between the two
    const t = setup({ countdown: 0 })
    let before: string[] = []
    t.session.start.mockImplementationOnce(async () => { before = t.types(); return (t.session.activeDir = 'rec-1') })
    await t.c.start(request)
    expect(before).toEqual(['reset', 'begin'])
    t.session.stop.mockImplementationOnce(async () => { before = t.types(); t.session.activeDir = null })
    await t.c.stop()
    expect(before.at(-1)).toBe('stopRequested')
    expect(t.types().at(-1)).toBe('stopped')
  })

  it('has nothing to zoom into when only the camera is filmed', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, source: { id: 'camera', kind: 'camera', name: 'Only my camera' }, webcam: true })
    expect(t.hudState()).toMatchObject({ cameraOnly: true })
    expect(t.hudState()).not.toHaveProperty('view')
    t.zoomKey()
    t.c.holdZoom({ x: 0.5, y: 0.5, zoom: 2, still: false })
    expect(t.marks.some((m) => 'zooms' in m)).toBe(false)
    await t.c.stop()
    expect(t.types().at(-1)).toBe('stopped')
  })

  it('starts at once when the countdown is off', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    expect(t.calls).not.toContain('numbers')
    expect(t.marks).toEqual([])
  })

  it('Escape during the countdown throws everything away', async () => {
    const t = setup()
    const started = t.c.start(request)
    await new Promise((r) => setTimeout(r, 0))
    t.escape()
    await started
    expect(t.session.discard).toHaveBeenCalledOnce()
    expect(t.types().at(-1)).toBe('reset')
    expect(t.c.running).toBe(false)
    expect(t.calls).toContain('back')
  })

  it('says why a recording did not start, and can start again', async () => {
    const t = setup({ startFails: true })
    await t.c.start(request)
    expect(t.reports.at(-1)).toEqual({ type: 'fail', message: 'No microphone.' })
    await t.c.start(request)
    expect(t.session.start).toHaveBeenCalledTimes(2)
  })

  it('notes every mistake once, from the key and from the bar, and none during a pause', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    const began = t.hudState().startedAtMs
    await t.later(5000)
    t.mistakeKey()
    t.mistakeKey() // still the same one
    expect(t.hudState().mistakes).toBe(1)
    await t.later(4000)
    t.hud.hoveredSince = Date.now() - 600 // the way to the button is not part of it
    t.c.act('mistake')
    const second = Date.now() - 600
    await t.later(4000)
    t.c.act('mistake') // the pointer never left the bar
    const third = Date.now()
    const { mistakes } = t.marks.at(-1) as { mistakes: number[] }
    expect(mistakes).toHaveLength(3)
    expect(mistakes[0]! - began).toBeGreaterThanOrEqual(5000)
    expect(mistakes.slice(1)).toEqual([second, third])
    t.hud.hoveredSince = null
    t.c.act('pause')
    await t.later(4000)
    t.mistakeKey()
    expect(t.hudState().mistakes).toBe(3)
    t.c.act('pause')
    await t.c.stop()
    expect(t.mistakeKeys()).toBe(false)
  })

  it('goes through the topics, notes when each began, and begins again with the first one', async () => {
    const t = setup({ countdown: 0, topics: [{ title: 'Hello', notes: ['wave'] }, { title: 'Demo', notes: [] }, { title: 'Wrap', notes: [] }] })
    await t.c.start(request)
    expect(t.hudState().topic).toEqual({
      number: 1, count: 3, now: { title: 'Hello', notes: ['wave'] }, next: 'Demo',
      all: ['Hello', 'Demo', 'Wrap'], visited: [0], sinceSec: expect.any(Number)
    })
    t.topicKey('back') // nothing before the first
    t.topicKey('next')
    expect(t.hudState().topic).toMatchObject({ number: 2, now: { title: 'Demo' }, next: 'Wrap', visited: [0, 1] })
    t.c.jumpTopic(2)
    t.c.jumpTopic(2) // jumping to the same topic is a no-op
    t.c.jumpTopic(99) // out of bounds ignored
    expect(t.hudState().topic).toMatchObject({ number: 3, now: { title: 'Wrap' }, next: null, visited: [0, 1, 2] })
    t.topicKey('next') // nothing after the last
    t.c.act('back')
    expect(t.marks.at(-1)).toEqual({ topics: ['Hello', 'Demo', 'Wrap', 'Demo'].map((title) => ({ atMs: expect.any(Number), title })) })
    t.c.act('restart')
    await vi.waitFor(() => expect(t.marks.at(-1)).toEqual({ topics: [{ atMs: expect.any(Number), title: 'Hello' }] }))
    await vi.waitFor(() => expect(t.c.active && !t.topicKeys()).toBe(false))
    await t.c.stop()
    expect(t.topicKeys()).toBe(false)
  })

  it('shares checked notes across displays and resets them for a new take', async () => {
    const t = setup({ countdown: 0, topics: [{ title: 'Intro', notes: ['Wave'] }, { title: 'Demo', notes: ['Click'] }] })
    await t.c.start(request)
    const marks = t.marks.length
    t.c.togglePoint(1, 0)
    expect(t.hudState().checkedPoints).toEqual([0])
    expect(t.live()?.hud?.checkedPoints).toEqual([0])
    expect(t.marks).toHaveLength(marks)
    t.topicKey('next')
    t.c.togglePoint(1, 0)
    t.c.togglePoint(2, 1)
    expect(t.live()?.hud?.checkedPoints).toEqual([])
    t.topicKey('back')
    expect(t.hudState().checkedPoints).toEqual([0])
    t.c.togglePoint(1, 0)
    expect(t.live()?.hud?.checkedPoints).toEqual([])
    t.c.togglePoint(1, 0)
    t.c.act('restart')
    await vi.waitFor(() => expect(t.live()?.hud?.checkedPoints).toEqual([]))
    await t.c.stop()
  })

  it('shows no topic and takes no key without a list', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    expect(t.hudState().topic).toBeUndefined()
    expect(t.topicKeys()).toBe(false)
  })

  it('gives a finished recording its usual look before it is shown, and shows it even when that fails', async () => {
    let t: ReturnType<typeof setup>
    const seen: unknown[] = []
    const finished = vi.fn(async (dir: string) => void seen.push(dir, t.session.stop.mock.calls.length, t.types().includes('stopped')))
    t = setup({ countdown: 0, finished })
    await t.c.start(request)
    await t.c.stop()
    expect(seen).toEqual(['rec-1', 1, false])
    expect(t.reports.at(-1)).toEqual({ type: 'stopped', dir: 'rec-1' })

    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const bad = setup({ countdown: 0, finished: async () => { throw new Error('the picture is gone') } })
    await bad.c.start(request)
    await bad.c.stop()
    expect(bad.reports.at(-1)).toEqual({ type: 'stopped', dir: 'rec-1' })
  })

  it('ends the video where the pointer went for the stop button', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.hud.hoveredSince = 12345
    t.c.act('stop')
    await vi.waitFor(() => expect(t.types().at(-1)).toBe('stopped'))
    expect(t.session.stop).toHaveBeenCalledWith(12345)
    await t.c.stop() // the shortcut pressed as well: nothing left to stop
    expect(t.session.stop).toHaveBeenCalledOnce()
  })

  it('notes pauses and leaves them out of the time shown', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    const from = t.hudState().startedAtMs
    vi.useFakeTimers({ now: from + 5000, toFake: ['Date'] })
    try {
      t.c.act('pause')
      expect(recordedSec(t.hudState(), from + 8000)).toBeCloseTo(5)
      vi.setSystemTime(from + 9000)
      t.c.act('pause')
      expect(recordedSec(t.hudState(), from + 10000)).toBeCloseTo(6)
      expect(t.marks.at(-1)).toEqual({ pauses: [{ fromMs: from + 5000, toMs: from + 9000 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('notes zooms made while recording, by key and in the live view', async () => {
    const t = setup({ countdown: 0 })
    t.zoomKey() // before the recording there is nothing to zoom
    await t.c.start(request)
    t.c.input({ type: 'move', x: 0.25, y: 0.75 })
    t.zoomKey()
    expect(t.live()).toMatchObject({ held: { x: 0.25, y: 0.75, still: false, zoom: 2 }, hud: { zoomed: true } })
    await t.later(800)
    t.c.holdZoom({ x: 0.9, y: 0.1, still: true, zoom: 3 }) // straight on to another place
    t.c.act('zoom')
    expect(t.hudState().zoomed).toBe(false)
    const ms = expect.any(Number)
    await vi.waitFor(() => expect(t.marks.at(-1)).toEqual({ zooms: [
      { fromMs: ms, toMs: ms, x: 0.25, y: 0.75, scale: 2 }, { fromMs: ms, toMs: ms, x: 0.9, y: 0.1, scale: 3, still: true }
    ] }))
    await t.c.stop()
    expect(t.live()).toBeNull()
    t.zoomKey()
    expect(t.c.running).toBe(false)
  })

  it('takes the turns of a wheel as one zoom, and a later change as the next', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, autoZoom: false })
    for (let i = 0; i < 4; i++) t.c.zoomBy(1, { x: 0.6, y: 0.4 }, true)
    expect(t.live()!.held).toMatchObject({ still: true, zoom: expect.closeTo(1.25 ** 4) })
    await t.later(2000)
    t.zoomKey('wider')
    const { zooms } = t.marks.at(-1) as { zooms: Array<{ scale: number; toMs?: number }> }
    expect(zooms.map((z) => z.scale)).toEqual([expect.closeTo(1.25 ** 4), expect.closeTo(1.25 ** 3)])
    expect(zooms[0]!.toMs).toBeDefined()
    for (let i = 0; i < 4; i++) t.zoomKey('wider')
    expect(t.live()!.held).toBeNull() // the whole picture again
  })

  it('grows a zoom around the place under the pointer', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.holdZoom({ x: 0.5, y: 0.5, still: true, zoom: 2 })
    t.c.zoomBy(1, { x: 0.7, y: 0.5 }, true)
    const { x, zoom } = t.live()!.held!
    // it was at 0.4 view from the middle and still is
    expect((0.7 - x) * zoom).toBeCloseTo(0.4)
  })

  it('lets a zoom stay where the pointer has led it, and follow again', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.input({ type: 'move', x: 0.3, y: 0.5 })
    t.zoomKey()
    t.c.input({ type: 'click', x: 0.7, y: 0.5 })
    t.zoomKey('stay')
    expect(t.live()!.held).toMatchObject({ x: expect.closeTo(0.66), still: true })
    t.zoomKey('stay')
    expect(t.live()!.held).toMatchObject({ x: 0.7, still: false })
  })

  it('zooms to an area, to a level and back while aiming', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.aimed({ kind: 'area', zoom: { x: 0.3, y: 0.3, still: true, zoom: 2.5 } })
    expect(t.live()!.held).toEqual({ x: 0.3, y: 0.3, still: true, zoom: 2.5 })
    t.c.setLevel(3)
    expect(t.live()!.held).toMatchObject({ x: 0.3, y: 0.3, still: true, zoom: 3 })
    t.c.aimed({ kind: 'click', x: 0.9, y: 0.9 })
    expect(t.live()!.held).toBeNull()
    t.c.aimed({ kind: 'click', x: 0.9, y: 0.9 })
    expect(t.live()!.held).toEqual({ x: 0.9, y: 0.9, still: false, zoom: 2 })
    t.c.setLevel(1)
    expect(t.live()!.held).toBeNull()
  })

  it('leaves the camera to the user who zooms by hand, until automatic zooms are switched on again', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.zoomKey()
    expect(t.live()!.autoZoom).toBe(false)
    expect(t.marks.at(-1)).toMatchObject({ autoUntilMs: expect.any(Number) })
    t.c.setAutoZoom(true)
    expect(t.marks.at(-1)).toEqual({ autoZoom: true, autoUntilMs: undefined })
    t.zoomKey()
    expect(t.live()!.autoZoom).toBe(true)
  })

  it('goes out of an automatic zoom as well', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.input({ type: 'click', x: 0.5, y: 0.5 })
    t.c.setLevel(1)
    expect(t.marks.at(-1)).toEqual({ zooms: [], autoUntilMs: expect.any(Number) })
  })

  it('goes out of an automatic zoom with the key and the button that go in, and shows that it can', async () => {
    for (const out of ['key', 'button'] as const) {
      const t = setup({ countdown: 0 })
      await t.c.start(request)
      expect(t.hudState().zoomed).toBe(false)
      t.c.input({ type: 'click', x: 0.5, y: 0.5 })
      expect(t.hudState().zoomed).toBe(true)
      const { outs } = t.live()!
      if (out === 'key') t.zoomKey()
      else t.c.act('zoom')
      expect(t.live()!).toMatchObject({ held: null, outs: outs + 1, hud: { zoomed: false } })
      expect(t.c.camera.zoom).toBe(1)
    }
  })

  it('shows in the recorder bar when an automatic zoom is over', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.input({ type: 'click', x: 0.5, y: 0.5 })
    expect(t.hudState().zoomed).toBe(true)
    await t.later(6000)
    await vi.waitFor(() => expect(t.hudState().zoomed).toBe(false))
  })

  it('can do without automatic zooms, from the start or from the middle', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, autoZoom: false })
    await vi.waitFor(() => expect(t.marks).toEqual([{ autoZoom: false }]))
    t.c.setAutoZoom(true)
    expect(t.live()?.autoZoom).toBe(true)
    await vi.waitFor(() => expect(t.marks.at(-1)).toEqual({ autoZoom: true }))
  })

  it('notes how the camera should move, for the finished video', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, motion: { speed: 'quick' } })
    await vi.waitFor(() => expect(t.marks).toEqual([{ motion: { speed: 'quick' } }]))
  })

  it('records although the live view cannot be opened', async () => {
    const t = setup({ countdown: 0, liveFails: true })
    await t.c.start(request)
    expect(t.c.running).toBe(true)
  })

  it('starts over with the same settings', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.act('restart')
    await vi.waitFor(() => expect(t.session.start).toHaveBeenCalledTimes(2))
    expect(t.session.discard).toHaveBeenCalledOnce()
  })

  it('changes between face and screen with the keys and the bar, and notes when', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, webcam: true })
    expect(t.marks).toEqual([{ autoViews: true }])
    expect(t.hudState().view).toBeNull()
    t.viewKey('face')
    expect(t.hudState().view).toBe('face')
    t.viewKey('face') // already there
    await t.later(5000)
    t.viewKey('screen')
    expect(t.hudState().view).toBe('side')
    await t.later(5000)
    t.c.act('screen')
    t.c.act('screen') // the same button again: Zoomies decides
    expect(t.hudState().view).toBeNull()
    const { views } = t.marks.at(-1) as { views: Array<{ atMs: number; view: string | null }> }
    expect(views.map((v) => v.view)).toEqual(['face', 'side', 'screen', null])
    expect(views[1]!.atMs - views[0]!.atMs).toBeGreaterThanOrEqual(5000)
    t.c.act('stop')
    await vi.waitFor(() => expect(t.types().at(-1)).toBe('stopped'))
    expect(t.viewKeys()).toBe(false)
  })

  it('has no views to change without a camera, and none by itself when that is switched off', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    expect(t.viewKeys()).toBe(false)
    t.c.act('face')
    expect(t.hudState()).not.toHaveProperty('view')
    expect(t.c.running).toBe(true)
    const off = setup({ countdown: 0 })
    await off.c.start({ ...request, webcam: true, autoViews: false })
    expect(off.marks).toEqual([])
  })

  it('starting over forgets the views that were chosen', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start({ ...request, webcam: true })
    t.viewKey('face')
    t.c.act('restart')
    await vi.waitFor(() => expect(t.session.start).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(t.hudState().view).toBeNull())
    await vi.waitFor(() => expect(t.c.active && t.c.running).toBe(true))
    t.viewKey('screen')
    expect(t.marks.at(-1)).toEqual({ views: [{ atMs: expect.any(Number), view: 'screen' }] })
  })

  it('tells the live view which webcam is active once capture has opened it, and releases it on restart', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    expect(t.live()?.webcam).toBeUndefined()
    await t.c.stop()

    let releaseStart!: () => void
    t.session.start.mockImplementationOnce(
      () =>
        new Promise<string>((res) => {
          releaseStart = () => {
            t.session.activeDir = 'rec-cam'
            res('rec-cam')
          }
        })
    )
    const starting = t.c.start({ ...request, webcam: true, webcamId: 'cam-1', webcamLabel: 'Sony ZV-E10' })
    await vi.waitFor(() => expect(t.live()?.webcam).toEqual({ id: 'cam-1', label: 'Sony ZV-E10', ready: false }))
    releaseStart()
    await starting
    expect(t.live()?.webcam).toEqual({ id: 'cam-1', label: 'Sony ZV-E10', ready: true })

    let releaseDiscard!: () => void
    t.session.discard.mockImplementationOnce(() => new Promise<void>((res) => (releaseDiscard = res)))
    t.c.act('restart')
    expect(t.live()?.webcam?.ready).toBe(false)
    releaseDiscard()
    await vi.waitFor(() => expect(t.live()?.webcam?.ready).toBe(true))
    await t.c.stop()
  })

  describe('while the window for OBS is open', () => {
    type Led = NonNullable<ReturnType<NonNullable<ControllerDeps['leader']>>>

    it('begins with what is shown live, and leaves the keys to that window', async () => {
      const zoom = { x: 0.3, y: 0.4, still: true, zoom: 2 }
      const t = setup({ countdown: 0, leader: () => ({ zoom, view: 'face' }) })
      await t.c.start({ ...request, webcam: true })
      expect(t.zoomKeys() || t.viewKeys()).toBe(false)
      const from = t.hudState().startedAtMs
      expect(t.marks).toEqual([
        { autoViews: true },
        { zooms: [{ fromMs: from, x: 0.3, y: 0.4, scale: 2, still: true }] },
        { views: [{ atMs: from, view: 'face' }] }
      ])
      expect(t.hudState()).toMatchObject({ zoomed: true, view: 'face' })
    })

    it('goes on zooming by itself after a zoom by hand, as the stream does', async () => {
      const t = setup({ countdown: 0, leader: () => ({ zoom: null, view: null }) })
      await t.c.start(request)
      expect(t.marks).toEqual([])
      t.c.holdZoom({ x: 0.3, y: 0.4, still: false, zoom: 2 })
      t.c.holdZoom(null)
      expect(t.live()!.autoZoom).toBe(true)
      expect(t.marks.at(-1)).not.toHaveProperty('autoUntilMs')
    })

    it('takes the keys when that window is closed, and only while recording', async () => {
      let led: Led | null = { zoom: null, view: null }
      const t = setup({ countdown: 0, leader: () => led })
      await t.c.start({ ...request, webcam: true })
      led = null
      t.c.leaderGone()
      expect(t.zoomKeys() && t.viewKeys()).toBe(true)
      t.viewKey('face')
      expect(t.hudState().view).toBe('face')
      await t.c.stop()
      t.c.leaderGone()
      expect(t.zoomKeys() || t.viewKeys()).toBe(false)
    })
  })
})
