import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  agyAssistantArgs, agyInput, assistantArgs, assistantProblem, assistantPrompt, ASSISTANTS, MOST_WISH, readNews, STOPPED, type AssistantId
} from '../../shared/ai/assistant'
import { lines } from '../../shared/ai/wire'
import { agyMcpConfig, agySettings, findAssistant, forShell, mcpConfig, type Launch } from './setup'

export const NO_CLAUDE = 'Claude Code was not found on this computer. Install it from claude.com/claude-code, sign in, and try again.'
export const NO_AGY = 'Antigravity CLI (agy) was not found on this computer. Install it from antigravity.google, sign in with agy login, and try again.'
export const NO_ASSISTANT = 'No supported AI program was found on this computer. Install Claude Code (claude.com/claude-code) or Antigravity (antigravity.google), sign in, and try again.'

const missingMessage = (program: AssistantId | null | undefined): string =>
  program === 'claude' ? NO_CLAUDE : program === 'agy' ? NO_AGY : NO_ASSISTANT

/** The program and everything it started. On Windows, ending the first one would leave the others running. */
function end(program: ChildProcess): void {
  if (process.platform === 'win32' && program.pid) spawn('taskkill', ['/pid', String(program.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => program.kill())
  else program.kill()
}

/** Runs the user's own Claude Code or Antigravity for a wish they typed into the editor. One at a time. */
export class Assistant {
  private running: { dir: string; stop(): void } | null = null
  /** conversations that can go on, by the recording they are about */
  private readonly sessions = new Map<string, { program: AssistantId; id: string }>()

  constructor(private readonly launch: Launch, private readonly find: (program: AssistantId) => string | null = findAssistant) {}

  installed(): AssistantId[] {
    return ASSISTANTS.filter((p) => this.find(p) !== null)
  }

  get available(): boolean {
    return this.installed().length > 0
  }

  /** Resolves with the answer. `recording`: its name; the tools reach no other one. */
  async ask(dir: string, recording: string, asked: string, doing: (what: string) => void, preferred?: AssistantId | null): Promise<string> {
    const wish = asked.trim().slice(0, MOST_WISH)
    if (!wish) throw new Error('Say what you want changed.')
    if (this.running) throw new Error('It is still busy with your last wish.')
    const program = preferred ?? this.installed()[0] ?? null
    if (!program) throw new Error(missingMessage(preferred))
    const binary = this.find(program)
    if (!binary) throw new Error(missingMessage(program))
    let stopped = false
    let runningProgram: ChildProcess | null = null
    this.running = {
      dir,
      stop: () => {
        stopped = true
        if (runningProgram) end(runningProgram)
      }
    }
    try {
      // a folder of its own: AI programs look around where they are started
      const folder = join(this.launch.home, 'assistant')
      await mkdir(folder, { recursive: true })
      const prev = this.sessions.get(dir)
      const session = prev?.program === program ? prev.id : null
      let rawArgs: string[]
      let input: string
      if (program === 'agy') {
        const agentsDir = join(folder, '.agents')
        await mkdir(agentsDir, { recursive: true })
        await writeFile(join(agentsDir, 'mcp_config.json'), agyMcpConfig(this.launch, recording) + '\n')
        const canonical = await realpath(folder).catch(() => resolve(folder))
        const settingsFile = join(folder, 'agy-settings.json')
        await writeFile(settingsFile, agySettings(canonical) + '\n')
        rawArgs = agyAssistantArgs(settingsFile, session)
        input = agyInput(assistantPrompt(wish, session !== null))
      } else {
        const config = join(folder, 'tools.json')
        await writeFile(config, mcpConfig(this.launch, recording) + '\n')
        rawArgs = assistantArgs(config, session)
        input = assistantPrompt(wish, session !== null)
      }
      if (stopped) throw new Error(STOPPED)
      const { file, args, shell } = forShell(binary, rawArgs)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      const started = spawn(file, args, { cwd: folder, env, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      runningProgram = started
      return await new Promise<string>((ok, fail) => {
        let result: { answer: string; failed: boolean } | null = null
        let complaint = ''
        started.stdout.setEncoding('utf8')
        started.stdout.on('data', lines((line) => {
          for (const n of readNews(line, program)) {
            if (n.kind === 'doing') doing(n.what)
            else if (n.kind === 'end') result = n
            else {
              if (n.id) this.sessions.set(dir, { program, id: n.id })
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
        started.stdin.end(input)
        started.on('error', (e) => fail(new Error(assistantProblem(e.message, program))))
        started.on('close', () => {
          if (stopped) fail(new Error(STOPPED))
          else if (result && !result.failed) ok(result.answer || 'Done.')
          else {
            // a conversation that cannot go on must not keep the next wish from working
            this.sessions.delete(dir)
            fail(new Error(assistantProblem(result?.answer || complaint.trim(), program)))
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
