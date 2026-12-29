import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGY_MCP_SERVER, ASSISTANT_TOOLS, STOPPED, type AssistantId } from '../../shared/ai/assistant'
import { Assistant, NO_AGY, NO_ASSISTANT, NO_CLAUDE } from './assistant'

let home: string
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'zoomies assistant '))))
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** a stand-in for an AI CLI that writes down how it was called; `body` has `said` (the standard input) and `out` */
function fakeCli(name: string, body: string): string {
  const script = join(home, `${name}.cjs`)
  writeFileSync(script, `const fs = require('fs'); const out = (o) => console.log(JSON.stringify(o)); const said = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(join(home, 'calls.jsonl'))}, JSON.stringify({ name: ${JSON.stringify(name)}, args: process.argv.slice(2), said, cwd: process.cwd() }) + '\\n');\n${body}`)
  const windows = process.platform === 'win32'
  const file = join(home, windows ? `${name}.cmd` : name)
  writeFileSync(file, windows ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`)
  chmodSync(file, 0o755)
  return file
}
const claude = (body: string): string => fakeCli('claude', body)
const agy = (body: string): string => fakeCli('agy', body)
const calls = (): Array<{ name: string; args: string[]; said: string; cwd: string }> => readFileSync(join(home, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const assistant = (file: string | null): Assistant => new Assistant({ exe: 'Zoomies.exe', script: 'cli.js', home }, (p) => (p === 'claude' ? file : null))
const withPrograms = (map: Partial<Record<AssistantId, string | null>>): Assistant => new Assistant({ exe: 'Zoomies.exe', script: 'cli.js', home }, (p) => map[p] ?? null)
const INIT = `out({ type: 'system', subtype: 'init', session_id: 'talk-1', mcp_servers: [{ name: 'zoomies', status: 'connected' }] });`
const AGY_INIT = `out({ event: 'init', conversation_id: 'agy-talk-1', init: { tools: ['mcp_${AGY_MCP_SERVER}_edit'] } });`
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

  it('edits videos with Antigravity (agy), keeps its conversation, and isolates sessions when switching', async () => {
    const agyBin = agy(`${AGY_INIT}
      out({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'mcp_${AGY_MCP_SERVER}_look' } });
      const msg = JSON.parse(said.trim()).message.content;
      out({ event: 'result', result: { conversation_id: 'agy-talk-1', status: 'SUCCESS', response: 'AGY: ' + msg.split('\\n').pop() } });`)
    const claudeBin = claude(`${INIT}
      out({ type: 'result', subtype: 'success', is_error: false, result: 'Claude: ' + said.split('\\n').pop() });`)
    const a = withPrograms({ claude: claudeBin, agy: agyBin })
    expect(a.installed()).toEqual(['claude', 'agy'])

    const doing: string[] = []
    expect(await a.ask('/r/rec-1', 'rec-1', 'trim "a" & %PATH%', (d) => doing.push(d), 'agy')).toBe('AGY: trim "a" & %PATH%')
    expect(doing).toEqual(['Looking at the video'])
    expect(await a.ask('/r/rec-1', 'rec-1', 'tighter', never, 'agy')).toBe('AGY: tighter')
    // switching to Claude on the same recording starts a fresh Claude conversation instead of reusing AGY's id
    expect(await a.ask('/r/rec-1', 'rec-1', 'now claude', never, 'claude')).toBe('Claude: now claude')
    a.forget('/r/rec-1')
    await a.ask('/r/rec-1', 'rec-1', 'fresh agy', never, 'agy')

    const [first, second, third, fourth] = calls()
    expect(first!.name).toBe('agy')
    expect(first!.args.join(' ')).not.toContain('trim')
    expect(first!.args).toContain('--input-format')
    expect(first!.args).toContain('--output-format')
    expect(first!.args).toContain('--disable-slash-commands')
    expect(first!.cwd).toContain('assistant')

    const mcp = JSON.parse(readFileSync(join(first!.cwd, '.agents', 'mcp_config.json'), 'utf8'))
    expect(mcp.mcpServers[AGY_MCP_SERVER].args.slice(-2)).toEqual(['--only', 'rec-1'])
    expect(mcp.mcpServers[AGY_MCP_SERVER].enabledTools).toEqual([...ASSISTANT_TOOLS])
    expect(mcp.mcpServers[AGY_MCP_SERVER].tools.edit).toEqual({ eager: true })

    const settingsFile = first!.args[first!.args.indexOf('--settings') + 1]!
    const agyCfg = JSON.parse(readFileSync(settingsFile, 'utf8'))
    expect(agyCfg.trustedWorkspaces).toHaveLength(1)
    expect(agyCfg.permissions.allow).toEqual([`mcp(${AGY_MCP_SERVER}/*)`])
    expect(agyCfg.permissions.deny).toContain('mcp(zoomies/*)')
    expect(agyCfg.permissions.deny).toContain('command(*)')

    expect(second!.args.slice(-2)).toEqual(['--conversation', 'agy-talk-1'])
    expect(JSON.parse(second!.said.trim())).toEqual({ event: 'user', message: { content: 'tighter' } })
    expect(third!.name).toBe('claude')
    expect(third!.args).not.toContain('--resume')
    expect(fourth!.name).toBe('agy')
    expect(fourth!.args).not.toContain('--conversation')
  })

  it('uses Antigravity automatically when only agy is installed', async () => {
    const a = withPrograms({ agy: agy(`${AGY_INIT} out({ event: 'result', result: { status: 'SUCCESS', response: 'All set.' } });`) })
    expect(a.available).toBe(true)
    expect(a.installed()).toEqual(['agy'])
    expect(await a.ask('/r/rec-1', 'rec-1', 'polish it', never)).toBe('All set.')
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
    await expect(assistant(null).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow(NO_ASSISTANT)
    await expect(assistant(null).ask('/r/rec-1', 'rec-1', 'x', never, 'claude')).rejects.toThrow(NO_CLAUDE)
    await expect(assistant(null).ask('/r/rec-1', 'rec-1', 'x', never, 'agy')).rejects.toThrow(NO_AGY)
    expect(assistant(null).available).toBe(false)
    const file = claude('')
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', '  ', never)).rejects.toThrow('Say what')
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('without saying why')
    claude(`out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); process.exitCode = 1`)
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('not signed in')
    claude(`${INIT.replace('connected', 'failed')} setInterval(() => {}, 1000);`)
    await expect(assistant(file).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('could not reach Zoomies')
    await expect(assistant(join(home, 'gone')).ask('/r/rec-1', 'rec-1', 'x', never)).rejects.toThrow('stopped')

    const agyFile = agy(`out({ event: 'result', result: { status: 'ERROR', response: '', error: 'authentication required' } }); process.exitCode = 1`)
    await expect(withPrograms({ agy: agyFile }).ask('/r/rec-1', 'rec-1', 'x', never, 'agy')).rejects.toThrow('agy login')
    agy(`out({ event: 'init', conversation_id: 'c1', init: { tools: ['run_command'] } }); setInterval(() => {}, 1000);`)
    await expect(withPrograms({ agy: agyFile }).ask('/r/rec-1', 'rec-1', 'x', never, 'agy')).rejects.toThrow('could not reach Zoomies')
  }, 15_000)
})
