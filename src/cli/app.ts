import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import type { ToolName } from '../shared/ai/tools'
import { AGENT_FILE, lines, type AgentAnswer, type AgentContent, type AgentFile } from '../shared/ai/wire'

const START_MS = 40_000
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The running Zoomies, seen from the command; starts it when it is not running. */
export class App {
  private socket: Promise<Socket> | null = null
  private nextId = 1
  private readonly waiting = new Map<number, { ok(c: AgentContent[]): void; fail(e: Error): void }>()

  constructor(private readonly home: string) {}

  async call(tool: ToolName, args: Record<string, unknown>, by: string): Promise<AgentContent[]> {
    const socket = await (this.socket ??= this.reach().catch((e) => {
      this.socket = null // it may work the next time
      throw e
    }))
    const id = this.nextId++
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail })
      socket.write(JSON.stringify({ id, tool, args, by }) + '\n')
    })
  }

  close(): void {
    void this.socket?.then((s) => s.end(), () => undefined)
  }

  private async file(): Promise<AgentFile> {
    try {
      return JSON.parse(await readFile(join(this.home, AGENT_FILE), 'utf8')) as AgentFile
    } catch {
      throw new Error('Zoomies was not found. Start it once and try again.')
    }
  }

  private async reach(): Promise<Socket> {
    const before = await this.file()
    const running = await this.connect(before.pipe)
    if (running) return running
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE // or it would start as this command again
    const app = spawn(before.exe, before.args, { detached: true, stdio: 'ignore', env })
    let failed: Error | null = null
    app.on('error', (e) => (failed = e))
    app.unref()
    for (const end = Date.now() + START_MS; Date.now() < end && !failed; await wait(250)) {
      const now = await this.file().catch(() => before)
      const socket = await this.connect(now.pipe)
      if (socket) return socket
    }
    throw new Error(`Zoomies did not start${failed ? `: ${(failed as Error).message}` : ' in time'}. Ask the user to open it.`)
  }

  private connect(path: string): Promise<Socket | null> {
    return new Promise((ok) => {
      const socket = connect(path)
      socket.once('error', () => ok(null))
      socket.once('connect', () => {
        socket.setEncoding('utf8')
        socket.on('data', lines((line) => this.answered(JSON.parse(line) as AgentAnswer)))
        socket.on('error', () => socket.destroy())
        socket.on('close', () => {
          this.socket = null
          for (const w of this.waiting.values()) w.fail(new Error('Zoomies was closed.'))
          this.waiting.clear()
        })
        ok(socket)
      })
    })
  }

  private answered(a: AgentAnswer): void {
    const w = this.waiting.get(a.id)
    this.waiting.delete(a.id)
    if ('error' in a) w?.fail(new Error(a.error))
    else w?.ok(a.content)
  }
}
