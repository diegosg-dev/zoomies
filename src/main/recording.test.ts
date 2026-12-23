import type { Display } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { HudState } from '../shared/ipc'
import { recordedSec } from '../shared/recorder/hudTime'
import type { UiAction } from '../shared/recorder/uiState'
import { RecordingController, type ControllerDeps, type RecordingRequest } from './recording'

const request: RecordingRequest = { source: { id: 'screen:1', kind: 'screen', name: 'Screen' }, mic: true, systemAudio: false, webcam: false }

function setup(over: { countdown?: number; startFails?: boolean } = {}) {
  const calls: string[] = []
  const reports: UiAction[] = []
  const marks: object[] = []
  let escape: (() => void) | null = null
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
    displayOf: () => ({}) as Display,
    countdownSec: () => over.countdown ?? 3,
    onEscape: (cb) => (escape = cb),
    report: (a) => reports.push(a),
    stepAside: () => calls.push('aside'),
    comeBack: () => calls.push('back'),
    wait: () => new Promise((r) => setTimeout(r, 1))
  })
  return { c, calls, reports, marks, session, hud, hudState: () => hudState!, escape: () => escape?.(), types: () => reports.map((r) => r.type) }
}

describe('RecordingController', () => {
  it('captures during the countdown and marks where the video begins', async () => {
    const t = setup()
    await t.c.start(request)
    expect(t.calls).toEqual(['aside', 'numbers', 'n3', 'n2', 'n1', 'n0', 'hud', 'numbers closed'])
    expect(t.types()).toEqual(['reset', 'begin', 'tick', 'tick', 'tick', 'started'])
    expect(t.marks).toEqual([{ beginAtMs: expect.any(Number) }])
    expect(t.c.running).toBe(true)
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

  it('starts over with the same settings', async () => {
    const t = setup({ countdown: 0 })
    await t.c.start(request)
    t.c.act('restart')
    await vi.waitFor(() => expect(t.session.start).toHaveBeenCalledTimes(2))
    expect(t.session.discard).toHaveBeenCalledOnce()
  })
})
