import { constants } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { Effort, firstInLine } from './effort'

const { PRIORITY_ABOVE_NORMAL, PRIORITY_NORMAL } = constants.priority

const setup = (setPriority = vi.fn()) => {
  const sleepAgain = vi.fn()
  const stayAwake = vi.fn(() => sleepAgain)
  // 3 is ahead from the start, like Chromium's graphics process
  const getPriority = (pid: number): number => (pid === 3 ? PRIORITY_ABOVE_NORMAL : PRIORITY_NORMAL)
  return { effort: new Effort({ stayAwake, processes: () => [1, 2, 3], setPriority, getPriority }), stayAwake, sleepAgain, setPriority }
}

describe('Effort', () => {
  it('keeps the computer awake and goes first while working', () => {
    const t = setup()
    t.effort.set(true)
    expect(t.stayAwake).toHaveBeenCalledTimes(1)
    expect(t.setPriority.mock.calls).toEqual([[1, PRIORITY_ABOVE_NORMAL], [2, PRIORITY_ABOVE_NORMAL]])
    expect(t.sleepAgain).not.toHaveBeenCalled()
  })

  it('gives back exactly what it changed', () => {
    const t = setup()
    t.effort.set(true)
    t.setPriority.mockClear()
    t.effort.set(false)
    expect(t.sleepAgain).toHaveBeenCalledTimes(1)
    expect(t.setPriority.mock.calls).toEqual([[1, PRIORITY_NORMAL], [2, PRIORITY_NORMAL]])
  })

  it('does nothing when nothing changed', () => {
    const t = setup()
    t.effort.set(false)
    t.effort.set(true)
    t.effort.set(true)
    t.effort.set(false)
    t.effort.set(false)
    expect(t.stayAwake).toHaveBeenCalledTimes(1)
    expect(t.sleepAgain).toHaveBeenCalledTimes(1)
  })

  it('also puts a window first that was opened later', () => {
    const setPriority = vi.fn()
    const pids = [1]
    const effort = new Effort({ stayAwake: () => () => undefined, processes: () => pids, setPriority, getPriority: () => PRIORITY_NORMAL })
    effort.set(true)
    pids.push(2)
    setPriority.mockClear()
    effort.set(true)
    expect(setPriority.mock.calls).toContainEqual([2, PRIORITY_ABOVE_NORMAL])
    setPriority.mockClear()
    effort.set(false)
    expect(setPriority.mock.calls).toEqual([[1, PRIORITY_NORMAL], [2, PRIORITY_NORMAL]])
  })

  it('works again a second time', () => {
    const t = setup()
    for (const on of [true, false, true]) t.effort.set(on)
    expect(t.stayAwake).toHaveBeenCalledTimes(2)
  })

  it('goes on when a process has already ended', () => {
    const t = setup(vi.fn(() => { throw new Error('no such process') }))
    expect(() => { t.effort.set(true); t.effort.set(false) }).not.toThrow()
    expect(t.sleepAgain).toHaveBeenCalledTimes(1)
    expect(() => firstInLine(undefined)).not.toThrow()
  })
})
