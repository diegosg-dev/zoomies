import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STOPPED } from '../../shared/ai/assistant'
import { Assistant, NO_CLAUDE } from './assistant'

let home: string
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'zoomies assistant '))))
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** a stand-in for Claude Code that writes down how it was called; `body` has `said` (the standard input) and `out` */
function claude(body: string): string {
  const script = join(home, 'claude.cjs')
  writeFileSync(script, `const fs = require('fs'); const out = (o) => console.log(JSON.stringify(o)); const said = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(join(home, 'calls.jsonl'))}, JSON.stringify({ args: process.argv.slice(2), said, cwd: process.cwd() }) + '\\n');\n${body}`)
  const windows = process.platform === 'win32'
  const file = join(home, windows ? 'claude.cmd' : 'claude')
  writeFileSync(file, windows ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`)
  chmodSync(file, 0o755)
  return file
}
const calls = (): Array<{ args: string[]; said: string; cwd: string }> => readFileSync(join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const assistant = (file: string | null): Assistant => new Assistant({ exe: 'Zoomies.exe', script: 'cli.js', home }, () => file)
const INIT = `out({ type: 'system', subtype: 'init', session_id: 'talk-1', mcp_servers: [{ name: 'zoomies', status: 'connected' }] });`
const never = (): void => undefined

describe('Assistant', () => {
  it('hands the wish over, says what happens, and goes on with the same conversation', async () => {
    const a = assistant(claude(`${INIT}
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__zoomies__edit', input: {} }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'Cut: ' + said.split('\\n').pop() });`))
    const doing: string[] = []
    // nothing of it may be taken for a part of the command
    expect(await a.ask('/r/rec-1', 'rec-1', 'cut "this" & that %PATH%', (d) => doing.push(d))).toBe('Cut: cut "this" & that %PATH%')
    expect(doing).toEqual(['Changing the video'])
    await a.ask('/r/rec-1', 'rec-1', 'more', never)
    a.forget('/r/rec-1')
    await a.ask('/r/rec-1', 'rec-1', 'again', never)
    const [first, second, third] = calls()
    expect(first!.args.join(' ')).not.toContain('this')
    expect(first!.args[first!.args.indexOf('--tools') + 1]).toBe('')
    expect(first!.cwd).toContain('assistant')
    expect(JSON.parse(readFileSync(first!.args[first!.args.indexOf('--mcp-config') + 1]!, 'utf8')).mcpServers.zoomies.args.slice(-2)).toEqual(['--only', 'rec-1'])
    expect(second!.args.slice(-2)).toEqual(['--resume', 'talk-1'])
    expect(second!.said).toBe('more')
    expect(third!.args).not.toContain('--resume')
  })

  it('stops when told to, and when the recording is closed, and takes the next wish then', async () => {
    const a = assistant(claude(`${INIT} setInterval(() => {}, 1000);`))
    const first = a.ask('/r/rec-1', 'rec-1', 'x', never)
    await expect(a.ask('/r/rec-1', 'rec-1', 'y', never)).rejects.toThrow('still busy')
    a.stop() // before it has even started
    await expect(first).rejects.toThrow(STOPPED)
    const second = a.ask('/r/rec-1', 'rec-1', 'x', never)
    second.catch(never)
    await vi.waitFor(() => expect(calls().length).toBeGreaterThan(0), 5000)
    a.forget('/r/rec-2') // another one
    a.forget('/r/rec-1')
    await expect(second).rejects.toThrow(STOPPED)
  }, 15_000)

  it('says what is wrong', async () => {
    await expect(assistant(null).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow(NO_CLAUDE)
    expect(assistant(null).available).toBe(false)
    const file = claude('')
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', '  ', never)).rejects.toThrow('Say what')
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('without saying why')
    claude(`out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); process.exitCode = 1`)
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('not signed in')
    claude(`${INIT.replace('connected', 'failed')} setInterval(() => {}, 1000);`)
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('could not reach Zoomies')
    await expect(assistant(join(home, 'gone')).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('stopped')
  }, 15_000)
})
