import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASSISTANT_TOOLS } from '../shared/ai/assistant'
import { argsFrom, help } from '../shared/ai/commandLine'
import { McpServer } from '../shared/ai/mcp'
import { keptTo, toolOf, TOOLS } from '../shared/ai/tools'
import { lines } from '../shared/ai/wire'
import { App } from './app'

/**
 * The command `zoomies`: the way in for AI programs. It runs inside Zoomies' own
 * program file started as plain Node, so nothing else has to be installed, and
 * hands everything to the running app.
 */
declare const __APP_VERSION__: string

const say = (text: string): void => void process.stdout.write(text + '\n')

/** `only`: the one recording that may be used, whatever else is asked for or opened in the meantime. */
function mcp(app: App, only: string | null): void {
  const server = new McpServer(__APP_VERSION__, (tool, args, by) => app.call(tool, only === null ? args : keptTo(only, tool, args), by), (m) => say(JSON.stringify(m)),
    only === null ? undefined : TOOLS.filter((t) => ASSISTANT_TOOLS.includes(t.name)))
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', lines((line) => void server.receive(line)))
  process.stdin.on('end', () => process.exit(0)) // the program that started us is gone
}

async function one(app: App, name: string, given: string[]): Promise<void> {
  const tool = toolOf(name.replaceAll('-', '_'))
  if (!tool) throw new Error(`There is no command "${name}".\n\n${help()}`)
  if (given.includes('--help')) return say(help(tool.name))
  const args = argsFrom(tool, given, () => readFileSync(0, 'utf8'))
  let folder: string | null = null
  for (const [i, c] of (await app.call(tool.name, args, 'An AI program')).entries()) {
    if (c.type === 'text') say(c.text)
    else {
      folder ??= mkdtempSync(join(tmpdir(), 'zoomies-look-'))
      const path = join(folder, `${String(i).padStart(2, '0')}.jpg`)
      writeFileSync(path, Buffer.from(c.data, 'base64'))
      say(path)
    }
  }
}

async function main(): Promise<void> {
  const [homeFlag, home, name, ...rest] = process.argv.slice(2)
  if (homeFlag !== '--home' || !home) throw new Error('This is started by Zoomies.')
  const app = new App(home)
  if (name === 'mcp') return mcp(app, rest[0] === '--only' && rest[1] ? rest[1] : null)
  if (!name || name === 'help' || name === '--help') return say(help(rest[0]))
  try {
    await one(app, name, rest)
  } finally {
    app.close()
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
  process.exitCode = 1
})
