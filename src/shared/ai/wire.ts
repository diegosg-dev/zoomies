import type { ToolName } from './tools'

/** Between the running app and the command `zoomies`, one JSON object per line. */
export interface AgentRequest {
  id: number
  tool: ToolName
  args: Record<string, unknown>
  /** who asks, for the message the user sees */
  by: string
}
export type AgentContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export type AgentAnswer = { id: number; content: AgentContent[] } | { id: number; error: string }

/** In the app's own folder: where it listens and how it is started. */
export const AGENT_FILE = 'agent.json'
export interface AgentFile {
  pipe: string
  exe: string
  args: string[]
}

/** Puts pieces of a stream back together into lines. */
export function lines(onLine: (line: string) => void): (chunk: string) => void {
  let rest = ''
  return (chunk) => {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop()!
    for (const p of parts) if (p.trim()) onLine(p)
  }
}
