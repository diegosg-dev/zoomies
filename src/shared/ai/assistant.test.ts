import { describe, expect, it } from 'vitest'
import {
  activeAssistant, agyAssistantArgs, agyInput, assistantArgs, assistantProblem, assistantPrompt, ASSISTANT_TOOLS, READY_WISHES, readNews
} from './assistant'
import { keptTo, TOOL_NAMES } from './tools'

const line = (o: object): string => JSON.stringify(o)

describe('the editor and Claude Code', () => {
  it('gives it the tools for one recording and none of its own', () => {
    const args = assistantArgs('/a b/tools.json', null)
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args).toContain('--strict-mcp-config')
    expect(args[args.indexOf('--allowedTools') + 1]!.split(',')).toEqual(ASSISTANT_TOOLS.map((t) => `mcp__zoomies__${t}`))
    expect(TOOL_NAMES).toEqual(expect.arrayContaining([...ASSISTANT_TOOLS]))
    expect(ASSISTANT_TOOLS).not.toContain('open_recording')
    expect(assistantArgs('c', 'abc').slice(-2)).toEqual(['--resume', 'abc'])
  })

  it('explains itself once, and afterwards only passes the wish on', () => {
    expect(assistantPrompt('less zoom', false)).toMatch(/You are the editor[\s\S]*less zoom$/)
    expect(assistantPrompt('less zoom', true)).toBe('less zoom')
    expect(READY_WISHES[0]!.wish).toContain('Do not export')
  })

  it('understands what is reported, and passes over the rest', () => {
    expect(readNews(line({ type: 'system', subtype: 'init', session_id: 's1', mcp_servers: [{ name: 'zoomies', status: 'connected' }] }))).toEqual([{ kind: 'session', id: 's1', reached: true }])
    expect(readNews(line({ type: 'system', subtype: 'init', session_id: 's1', mcp_servers: [{ name: 'zoomies', status: 'failed' }] }))).toEqual([{ kind: 'session', id: 's1', reached: false }])
    expect(readNews(line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hm' }, { type: 'tool_use', name: 'mcp__zoomies__look', input: {} }, { type: 'tool_use', name: 'mcp__zoomies__check_job', input: {} }] } })))
      .toEqual([{ kind: 'doing', what: 'Looking at the video' }])
    expect(readNews(line({ type: 'result', subtype: 'success', is_error: false, result: ' Done. ' }))).toEqual([{ kind: 'end', answer: 'Done.', failed: false }])
    expect(readNews(line({ type: 'result', subtype: 'error_during_execution', is_error: true }))).toEqual([{ kind: 'end', answer: '', failed: true }])
    for (const l of ['no json', 'null', '7', line({ type: 'user' }), line({ type: 'assistant' })]) expect(readNews(l)).toEqual([])
  })

  it('says what to do when it does not work', () => {
    expect(assistantProblem('Not logged in · Please run /login')).toContain('sign in')
    expect(assistantProblem("error: unknown option '--strict-mcp-config'")).toContain('claude update')
    expect(assistantProblem('')).toContain('without saying why')
  })

  it('keeps the tools to the recording they were given for', () => {
    expect(keptTo('rec-1', 'look', { at: [3] })).toEqual({ at: [3], recording: 'rec-1' })
    expect(keptTo('rec-1', 'edit', { recording: 'rec-1' })).toEqual({ recording: 'rec-1' })
    expect(keptTo('rec-1', 'look', { recording: 'rec-1-short-2' })).toEqual({ recording: 'rec-1-short-2' })
    for (const other of ['rec-1-short-', 'rec-1-short-2/../x', 'rec-10', 'rec-10-short-1']) expect(() => keptTo('rec-1', 'edit', { recording: other })).toThrow('Only the recording')
    expect(() => keptTo('rec-1', 'edit', { recording: 'rec-2' })).toThrow('Only the recording rec-1')
    expect(keptTo('rec-1', 'check_job', {})).toEqual({})
  })
})

describe('the editor and Antigravity', () => {
  it('picks whichever AI program is available or chosen', () => {
    expect(activeAssistant([], null)).toBeNull()
    expect(activeAssistant(['agy'], null)).toBe('agy')
    expect(activeAssistant(['claude', 'agy'], null)).toBe('claude')
    expect(activeAssistant(['claude', 'agy'], 'agy')).toBe('agy')
    expect(activeAssistant(['agy'], 'claude')).toBe('agy')
  })

  it('builds stream-json args and stdin prompts for agy', () => {
    const args = agyAssistantArgs('/a b/agy-settings.json', null)
    expect(args).toEqual(['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--settings', '/a b/agy-settings.json'])
    expect(agyAssistantArgs('s.json', 'conv-1').slice(-2)).toEqual(['--conversation', 'conv-1'])
    expect(JSON.parse(agyInput('cut this'))).toEqual({ event: 'user', message: { content: 'cut this' } })
  })

  it('understands agy stream-json events', () => {
    expect(readNews(line({ event: 'init', conversation_id: 'c1', init: { tools: ['run_command', 'mcp_zoomies_editor_edit'] } }), 'agy'))
      .toEqual([{ kind: 'session', id: 'c1', reached: true }])
    expect(readNews(line({ event: 'init', conversation_id: 'c1', init: { tools: ['run_command', 'call_mcp_tool'] } }), 'agy'))
      .toEqual([{ kind: 'session', id: 'c1', reached: true }])
    expect(readNews(line({ event: 'init', conversation_id: 'c1', init: { tools: ['run_command'] } }), 'agy'))
      .toEqual([{ kind: 'session', id: 'c1', reached: false }])
    expect(readNews(line({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'mcp_zoomies_editor_look' } }), 'agy'))
      .toEqual([{ kind: 'doing', what: 'Looking at the video' }])
    expect(readNews(line({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName: 'zoomies_editor', ToolName: 'edit' } } } }), 'agy'))
      .toEqual([{ kind: 'doing', what: 'Changing the video' }])
    expect(readNews(line({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { ServerName: 'other', ToolName: 'edit' } } } }), 'agy'))
      .toEqual([])
    expect(readNews(line({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'mcp_zoomies_editor_check_job' } }), 'agy'))
      .toEqual([])
    expect(readNews(line({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: ' Done. \n' } }), 'agy'))
      .toEqual([{ kind: 'end', answer: 'Done.', failed: false }])
    expect(readNews(line({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', response: '', error: 'authentication required' } }), 'agy'))
      .toEqual([{ kind: 'end', answer: 'authentication required', failed: true }])
    for (const l of ['no json', 'null', line({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hi' } })]) {
      expect(readNews(l, 'agy')).toEqual([])
    }
  })

  it('gives Antigravity-specific hints when it fails', () => {
    expect(assistantProblem('authentication required', 'agy')).toContain('agy login')
    expect(assistantProblem('unknown flag: --disable-slash-commands', 'agy')).toContain('agy update')
    expect(assistantProblem('quota exceeded', 'agy')).toBe('Antigravity says: quota exceeded')
    expect(assistantProblem('', 'agy')).toBe('Antigravity stopped without saying why.')
  })
})
