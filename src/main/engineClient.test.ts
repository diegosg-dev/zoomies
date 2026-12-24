import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ windows: [] as Array<{ destroyed: boolean; sent: unknown[][] }>, ipc: null as unknown as import('node:events').EventEmitter }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const ipc = Object.assign(new EventEmitter(), { handle: () => undefined })
  fake.ipc = ipc
  class BrowserWindow extends EventEmitter {
    destroyed = false
    sent: unknown[][] = []
    webContents = Object.assign(new EventEmitter(), {
      session: { setDisplayMediaRequestHandler: () => undefined },
      send: (...args: unknown[]) => void this.sent.push(args)
    })
    constructor() {
      super()
      fake.windows.push(this)
    }
    isDestroyed = (): boolean => this.destroyed
    destroy(): void {
      this.destroyed = true
      this.emit('closed')
    }
  }
  return { BrowserWindow, ipcMain: ipc, desktopCapturer: {} }
})

const { EngineClient } = await import('./engineClient')
type Win = EventEmitter & { webContents: EventEmitter; destroyed: boolean; sent: unknown[][] }

const open = () => new EngineClient(async (win) => void fake.ipc.emit('engine:ready', { sender: win.webContents }))
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 5))
const windows = (): Win[] => fake.windows as unknown as Win[]

describe('EngineClient.rest', () => {
  beforeEach(() => {
    fake.windows.length = 0
    fake.ipc.removeAllListeners()
  })

  it('closes an idle window, and the next work opens a new one', async () => {
    const engine = open()
    engine.warmUp()
    await settled()
    engine.rest()
    expect(windows().map((w) => w.destroyed)).toEqual([true])
    void engine.prepare({} as never)
    await settled()
    expect(windows().map((w) => w.destroyed)).toEqual([true, false])
    expect(windows()[1]!.sent).toHaveLength(1)
  })

  it('leaves a window alone that is at work', async () => {
    const engine = open()
    const work = engine.prepare({} as never)
    await settled()
    engine.rest()
    expect(windows()[0]!.destroyed).toBe(false)
    fake.ipc.emit('engine:result', { sender: windows()[0]!.webContents }, 1, {})
    await work
    engine.rest()
    expect(windows()[0]!.destroyed).toBe(true)
  })

  it('does nothing when there is no window', () => {
    expect(() => open().rest()).not.toThrow()
    expect(windows()).toHaveLength(0)
  })
})
