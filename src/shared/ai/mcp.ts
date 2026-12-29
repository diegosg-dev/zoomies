import { STANDARDS } from './standard'
import { INSTRUCTIONS, TOOLS, type Tool, type ToolName } from './tools'
import type { AgentContent } from './wire'

/**
 * The Model Context Protocol as far as a list of tools needs it: JSON-RPC, one
 * message per line (https://modelcontextprotocol.io/specification). Small enough
 * not to need a library that would have to be shipped along.
 */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

type Id = string | number
interface Message { jsonrpc?: string; id?: Id | null; method?: string; params?: Record<string, unknown> }
export type Call = (tool: ToolName, args: Record<string, unknown>, by: string) => Promise<AgentContent[]>

const NAMES: Record<string, string> = {
  'claude-code': 'Claude Code', 'claude-ai': 'Claude', 'codex-mcp-client': 'Codex', 'cursor-vscode': 'Cursor',
  antigravity: 'Antigravity', 'antigravity-cli': 'Antigravity', 'antigravity-client': 'Antigravity', agy: 'Antigravity'
}

export class McpServer {
  private by = 'An AI program'

  constructor(private readonly version: string, private readonly call: Call, private readonly send: (message: object) => void, private readonly tools: readonly Tool[] = TOOLS) {}

  /** One line from the other side. */
  async receive(line: string): Promise<void> {
    let m: Message
    try {
      m = JSON.parse(line) as Message
    } catch {
      return this.send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } })
    }
    if (typeof m !== 'object' || m === null || typeof m.method !== 'string') {
      // an answer to something we never asked, or nonsense
      if (m && typeof m === 'object' && ('result' in m || 'error' in m)) return
      return this.send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'not a request' } })
    }
    const { id, method, params = {} } = m
    if (id === undefined || id === null) return // notifications want no answer
    const answer = (result: object): void => this.send({ jsonrpc: '2.0', id, result })
    const refuse = (code: number, message: string): void => this.send({ jsonrpc: '2.0', id, error: { code, message } })
    switch (method) {
      case 'initialize': {
        const info = params.clientInfo as { name?: unknown; title?: unknown } | undefined
        const name = typeof info?.name === 'string' ? info.name : ''
        this.by = NAMES[name] ?? (typeof info?.title === 'string' && info.title ? info.title : name || this.by)
        const asked = String(params.protocolVersion)
        return answer({
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: 'zoomies', title: 'Zoomies', version: this.version }, instructions: INSTRUCTIONS
        })
      }
      case 'ping':
        return answer({})
      case 'tools/list':
        return answer({ tools: this.tools })
      case 'prompts/list':
        return answer({ prompts: STANDARDS.map((s) => ({ name: s.id, title: s.name, description: s.hint })) })
      case 'prompts/get': {
        const prompt = STANDARDS.find((s) => s.id === params.name)
        if (!prompt) return refuse(-32602, `There is no prompt "${String(params.name)}".`)
        return answer({ description: prompt.hint, messages: [{ role: 'user', content: { type: 'text', text: prompt.wish } }] })
      }
      case 'tools/call': {
        const tool = this.tools.find((t) => t.name === params.name)
        if (!tool) return refuse(-32602, `There is no tool "${String(params.name)}".`)
        try {
          return answer({ content: await this.call(tool.name, (params.arguments ?? {}) as Record<string, unknown>, this.by) })
        } catch (e) {
          // told as a result, so that the program can read it and try again
          return answer({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true })
        }
      }
      default:
        return refuse(-32601, `Zoomies does not know ${method}`)
    }
  }
}
