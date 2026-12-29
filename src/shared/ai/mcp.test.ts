import { describe, expect, it } from 'vitest'
import { argsFrom, help } from './commandLine'
import { McpServer } from './mcp'
import { TOOL_NAMES, toolOf, TOOLS } from './tools'
import { lines } from './wire'

const talk = async (...messages: unknown[]): Promise<Array<Record<string, any>>> => {
  const out: Array<Record<string, any>> = []
  const server = new McpServer('1.2.3', async (tool, args, by) => {
    if (tool === 'undo') throw new Error('nothing to undo')
    return [{ type: 'text', text: JSON.stringify([tool, args, by]) }]
  }, (m) => out.push(m))
  for (const m of messages) await server.receive(typeof m === 'string' ? m : JSON.stringify(m))
  return out
}
const init = (protocolVersion: string) => ({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'claude-code', version: '2' } } })

describe('McpServer', () => {
  it('introduces itself in the version that was asked for, or its newest', async () => {
    const [a] = await talk(init('2025-06-18'))
    expect(a).toMatchObject({ jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'zoomies', version: '1.2.3' } } })
    expect((await talk(init('1999-01-01')))[0]!.result.protocolVersion).toBe('2025-11-25')
  })

  it('lists the tools and calls them in the name of the program', async () => {
    const out = await talk(init('2025-06-18'), { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'a', method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'look', arguments: { at: [1] } } })
    expect(out).toHaveLength(3)
    expect(out[1]!.result.tools.map((t: { name: string }) => t.name)).toEqual([...TOOL_NAMES])
    expect(out[2]).toEqual({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: '["look",{"at":[1]},"Claude Code"]' }] } })
    const agyOut = await talk(
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'antigravity-cli', version: '1' } } },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: { at: [1] } } }
    )
    expect(agyOut[1]).toEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '["look",{"at":[1]},"Antigravity"]' }] } })
  })

  it('offers the two usual requests as prompts', async () => {
    const out = await talk({ jsonrpc: '2.0', id: 1, method: 'prompts/list' }, { jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'next_round' } }, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'x' } })
    expect(out[0]!.result.prompts.map((p: { name: string }) => p.name)).toEqual(['first_cut', 'next_round'])
    expect(out[1]!.result.messages[0].content.text).toContain('changed_by_user')
    expect(out[2]!.error.code).toBe(-32602)
    expect(help('first-cut')).toContain('check_video')
  })

  it('gives reasons as results, and answers nonsense without falling over', async () => {
    const out = await talk('{', '[]', '7', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'undo' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete' } }, { jsonrpc: '2.0', id: 3, method: 'resources/list' }, { jsonrpc: '2.0', id: 4, method: 'ping' })
    expect(out.map((m) => m.error?.code ?? m.result)).toEqual([-32700, -32600, -32600, { content: [{ type: 'text', text: 'nothing to undo' }], isError: true }, -32602, -32601, {}])
  })
})

describe('the commands', () => {
  const none = (): string => { throw new Error('nothing to read') }
  it('take simple options', () => {
    const look = toolOf('look')!
    expect(argsFrom(look, ['--at', '3,5.5', '--raw', '--recording', 'rec-1'], none)).toEqual({ at: [3, 5.5], raw: true, recording: 'rec-1' })
    expect(argsFrom(look, ['--at=[2]', '--raw', 'false'], none)).toEqual({ at: [2], raw: false })
    expect(argsFrom(toolOf('export')!, ['--size', '720'], none)).toEqual({ size: 720 })
    expect(argsFrom(toolOf('export')!, ['--fps', '30', '--steady'], none)).toEqual({ fps: 30, steady: true })
  })
  it('take everything else as JSON', () => {
    expect(argsFrom(toolOf('edit')!, ['--recording', 'r', '-'], () => '{"cut":[{"start":1,"end":2}]}')).toEqual({ recording: 'r', cut: [{ start: 1, end: 2 }] })
  })
  it('say what is wrong', () => {
    const look = toolOf('look')!
    expect(() => argsFrom(look, ['--size', '3'], none)).toThrow('There is no --size. look takes: --recording --at --across --raw')
    expect(() => argsFrom(look, ['--at', 'x'], none)).toThrow('is not a list like 3,5.2')
    expect(() => argsFrom(look, ['--at'], none)).toThrow('--at needs a value')
    expect(() => argsFrom(look, ['12'], none)).toThrow('"12" is not an option')
    expect(() => argsFrom(look, ['-'], () => '[]')).toThrow('JSON object')
  })
  it('explain every command and every field', () => {
    for (const t of TOOLS) {
      expect(help()).toContain(t.name)
      for (const field of Object.keys(t.inputSchema.properties!)) expect(help(t.name)).toContain(`  ${field} (`)
    }
    expect(help('edit')).toContain('view (string, needed): face | side | screen | auto')
  })
})

describe('lines', () => {
  it('puts pieces back together', () => {
    const got: string[] = []
    const take = lines((l) => got.push(l))
    for (const piece of ['{"a"', ':1}\n{"b":2}\n\n{"c', '":3}\n']) take(piece)
    expect(got).toEqual(['{"a":1}', '{"b":2}', '{"c":3}'])
  })
})
