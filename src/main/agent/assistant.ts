import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assistantArgs, assistantProblem, assistantPrompt, MOST_WISH, readNews, STOPPED } from '../../shared/ai/assistant'
import { lines } from '../../shared/ai/wire'
import { findClaude, forShell, mcpConfig, type Launch } from './setup'

export const NO_CLAUDE = 'Claude Code was not found on this computer. Install it from claude.com/claude-code, sign in, and try again.'

/** The program and everything it started. On Windows, ending the first one would leave the others running. */
function end(program: ChildProcess): void {
  if (process.platform === 'win32' && program.pid) spawn('taskkill', ['/pid', String(program.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => program.kill())
  else program.kill()
}

/** Runs the user's own Claude Code for a wish they typed into the editor. One at a time. */
export class Assistant {
  private running: { dir: string; stop(): void } | null = null
  /** conversations that can go on, by the recording they are about */
  private readonly sessions = new Map<string, string>()

  constructor(private readonly launch: Launch, private readonly find: () => string | null = findClaude) {}

  get available(): boolean {
    return this.find() !== null
  }

  /** Resolves with the answer. `recording`: its name; the tools reach no other one. */
  async ask(dir: string, recording: string, asked: string, doing: (what: string) => void): Promise<string> {
    const wish = asked.trim().slice(0, MOST_WISH)
    if (!wish) throw new Error('Say what you want changed.')
    if (this.running) throw new Error('It is still busy with your last wish.')
    const claude = this.find()
    if (!claude) throw new Error(NO_CLAUDE)
    let stopped = false
    let program: ChildProcess | null = null
    this.running = {
      dir,
      stop: () => {
        stopped = true
        if (program) end(program)
      }
    }
    try {
      // a folder of its own: Claude Code looks around where it is started
      const folder = join(this.launch.home, 'assistant')
      await mkdir(folder, { recursive: true })
      const config = join(folder, 'tools.json')
      await writeFile(config, mcpConfig(this.launch, recording) + '\n')
      if (stopped) throw new Error(STOPPED)
      const session = this.sessions.get(dir) ?? null
      const { file, args, shell } = forShell(claude, assistantArgs(config, session))
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const started = spawn(file, args, { cwd: folder, env, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      program = started
      return await new Promise<string>((ok, fail) => {
        let result: { answer: string; failed: boolean } | null = null
        let complaint = ''
        started.stdout.setEncoding('utf8')
        started.stdout.on('data', lines((line) => {
          for (const n of readNews(line)) {
            if (n.kind === 'doing') doing(n.what)
            else if (n.kind === 'end') result = n
            else {
              this.sessions.set(dir, n.id)
              if (!n.reached) {
                complaint = 'it could not reach Zoomies'
                end(started)
              }
            }
          }
        }))
        started.stderr.setEncoding('utf8')
        started.stderr.on('data', (t: string) => (complaint = (complaint + t).slice(-2000)))
        started.stdin.on('error', () => undefined) // it ended before it had read everything; the reason comes below
        started.stdin.end(assistantPrompt(wish, session !== null))
        started.on('error', (e) => fail(new Error(assistantProblem(e.message))))
        started.on('close', () => {
          if (stopped) fail(new Error(STOPPED))
          else if (result && !result.failed) ok(result.answer || 'Done.')
          else {
            // a conversation that cannot go on must not keep the next wish from working
            this.sessions.delete(dir)
            fail(new Error(assistantProblem(result?.answer || complaint.trim())))
          }
        })
      })
    } finally {
      this.running = null
    }
  }

  stop(): void {
    this.running?.stop()
  }

  /** The recording was closed: what comes next is another conversation. */
  forget(dir: string | null): void {
    if (this.running?.dir === dir) this.stop()
    if (dir) this.sessions.delete(dir)
  }
}
