import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({ proc: null as unknown }))
vi.mock('node:child_process', async (original) => ({ ...(await original<object>()), spawn: () => made.proc }))
vi.mock('../../shared/capture/screenArgs', () => ({ livePictureArgs: () => ({ width: 4, height: 4, args: [] }) }))
vi.mock('../effort', () => ({ firstInLine: () => undefined }))
import { LivePictures } from './livePictures'

const SIZE = (4 * 4 * 3) / 2
const half = (n: number): Buffer => Buffer.alloc(SIZE / 2, n)

describe('the live picture of a window that does not keep up', () => {
  let live: LivePictures | null = null
  afterEach(() => live?.stop())

  it('never shows half of one picture and half of another', async () => {
    const stdout = new EventEmitter()
    made.proc = Object.assign(new EventEmitter(), { stdout, stderr: new EventEmitter(), pid: 1, kill: () => true })
    const shown: number[][] = []
    const to = { isDestroyed: () => false, send: (_: string, p: { data: Buffer }) => void shown.push([...p.data]) } as unknown as WebContents
    live = new LivePictures({ ffmpeg: () => 'ffmpeg', target: async () => ({}) as never, visible: () => true, to })
    await new Promise((r) => setTimeout(r, 0))
    for (const n of [1, 2, 3]) stdout.emit('data', Buffer.concat([half(n), half(n)]))
    expect(shown).toHaveLength(3)
    // the window is behind when this picture begins to come in, and has caught up when it ends
    stdout.emit('data', half(4))
    live.seen()
    stdout.emit('data', half(4))
    for (const p of shown) expect(new Set(p).size).toBe(1)
    expect(shown.at(-1)![0]).toBe(4)
  })
  it('takes one picture where one is enough, and says that nothing is captured any more', async () => {
    const stdout = new EventEmitter()
    const kill = vi.fn(() => true)
    made.proc = Object.assign(new EventEmitter(), { stdout, stderr: new EventEmitter(), pid: 1, kill })
    const send = vi.fn()
    const onStopped = vi.fn()
    live = new LivePictures({ ffmpeg: () => 'ffmpeg', target: async () => ({}) as never, visible: () => true, to: { isDestroyed: () => false, send } as unknown as WebContents, once: true, onStopped })
    await new Promise((r) => setTimeout(r, 0))
    stdout.emit('data', half(1))
    expect(onStopped).not.toHaveBeenCalled()
    stdout.emit('data', Buffer.concat([half(1), half(2), half(2)]))
    ;(made.proc as EventEmitter).emit('exit')
    expect(send).toHaveBeenCalledTimes(1) // no 'gone' either: the picture stays
    expect(kill).toHaveBeenCalled()
    expect(onStopped).toHaveBeenCalled()
    expect(live.ended).toBe(false)
  })
})
