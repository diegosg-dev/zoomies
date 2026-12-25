import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { lines, type AgentAnswer, type AgentContent, type AgentRequest } from '../../shared/ai/wire'

/**
 * Where the command `zoomies` reaches the running app. Not a network port, so no
 * website and no other computer gets here; the name is new at every start and only
 * written down in the user's own folder.
 */
export class AgentPipe {
  readonly path: string
  private readonly server: Server
  private readonly open = new Set<Socket>()

  constructor(folder: string, private readonly answer: (r: AgentRequest) => Promise<AgentContent[]>) {
    const name = `zoomies-${randomBytes(12).toString('hex')}`
    this.path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(folder, `${name}.sock`)
    this.server = createServer((socket) => this.serve(socket))
  }

  listen(): Promise<void> {
    return new Promise((ok, fail) => {
      this.server.once('error', fail)
      this.server.listen(this.path, () => {
        this.server.off('error', fail)
        this.server.on('error', (e) => console.error('agent pipe:', e))
        ok()
      })
    })
  }

  close(): void {
    this.server.close()
    for (const s of this.open) s.destroy()
  }

  private serve(socket: Socket): void {
    this.open.add(socket)
    socket.setEncoding('utf8')
    socket.on('close', () => this.open.delete(socket))
    socket.on('error', () => socket.destroy()) // the program went away
    socket.on('data', lines((line) => void this.one(socket, line)))
  }

  private async one(socket: Socket, line: string): Promise<void> {
    let id = 0
    let answer: AgentAnswer
    try {
      const r = JSON.parse(line) as AgentRequest
      id = r.id
      answer = { id, content: await this.answer(r) }
    } catch (e) {
      answer = { id, error: e instanceof Error ? e.message : String(e) }
    }
    if (!socket.destroyed) socket.write(JSON.stringify(answer) + '\n')
  }
}
