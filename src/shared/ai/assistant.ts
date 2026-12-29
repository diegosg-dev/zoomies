import { FIRST_CUT } from './standard'
import type { ToolName } from './tools'

/**
 * The editor's own way to an AI program: the user types a wish, and Claude Code or Antigravity,
 * which they installed and pay for themselves, carries it out with the tools of Zoomies. This is
 * the part that knows the words on both sides; main/agent/assistant.ts starts and stops the program.
 */

export const ASSISTANTS = ['claude', 'agy'] as const
export type AssistantId = (typeof ASSISTANTS)[number]
export const ASSISTANT_NAME: Record<AssistantId, string> = { claude: 'Claude Code', agy: 'Antigravity' }
/** distinct from the user's global "zoomies" MCP entry, so Antigravity never mixes the two up */
export const AGY_MCP_SERVER = 'zoomies_editor'

export const activeAssistant = (available: readonly AssistantId[], chosen: AssistantId | null | undefined): AssistantId | null =>
  chosen && available.includes(chosen) ? chosen : (available[0] ?? null)

/** Everything it needs for the recording that is open, and nothing that leads to another one. */
export const ASSISTANT_TOOLS: readonly ToolName[] = ['get_recording', 'listen', 'look', 'check_video', 'edit', 'undo', 'styles', 'make_captions', 'make_short', 'make_version', 'save_picture', 'export', 'check_job', 'cancel_job', 'preferences']

export const MOST_WISH = 4000
/** what comes back instead of an answer when the user stopped it */
export const STOPPED = 'Stopped.'

/** Claude Code's own tools (files, commands, the web) stay switched off: `--tools ""`. */
export const assistantArgs = (config: string, session: string | null): string[] => [
  '-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', config, '--strict-mcp-config', '--disable-slash-commands',
  '--tools', '', '--allowedTools', ASSISTANT_TOOLS.map((t) => `mcp__zoomies__${t}`).join(','), ...(session ? ['--resume', session] : [])
]

/** Antigravity CLI in headless streaming mode: prompt goes on stdin, permissions and MCP trust come from `--settings`. */
export const agyAssistantArgs = (settings: string, session: string | null): string[] => [
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands',
  '--settings', settings, ...(session ? ['--conversation', session] : [])
]

/** One user prompt line for `agy --input-format stream-json`. */
export const agyInput = (prompt: string): string => JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'

/** Goes in through the standard input, because a wish is no part of a command line. */
export const assistantPrompt = (wish: string, follows: boolean): string => follows ? wish : `You are the editor inside Zoomies, a screen recorder. The user has a recording open in front of them, types a wish into its window and watches what you do. The zoomies tools are all you have, and they only reach this recording and the shorts and versions you make of it.

- Do the whole job by yourself. Only ask back when the wish can mean very different things, or a tool says that the user has to agree first.
- Look at the finished picture before and after you change something, and repair what looks or sounds broken.
- Change nothing that was not asked for.
- If the user tells you what they like in videos in general, note it with preferences, and say that you did.
- Then answer in the language of the wish, in at most three short sentences for someone who does not know the tools: what is different now, and what you were not sure about. No Markdown, no ids. Give times as minutes and seconds of the finished video.

The wish:
${wish}`

/** Wishes that are one press away. */
export const READY_WISHES: ReadonlyArray<{ name: string; hint: string; wish: string }> = [
  FIRST_CUT,
  {
    name: 'Fix my mistakes', hint: 'Bad takes, slips and coughs out; nothing else changes',
    wish: `Take my mistakes out and change nothing else. If there are no captions yet, make them first and leave them switched off in the video if I had none. Use check_video: where I said something several times, keep the best take, usually the last. Cut out false starts, coughs and talk about the recording. Leave in what may have been meant. Then use check_video again, and read whether everything still makes sense.`
  },
  {
    name: 'Direct the camera', hint: 'Face, screen, corner and closeness, where they fit',
    wish: 'Direct my camera to fit what I say and do: my face where I tell something, both or the screen where I show something. Put the small camera where it hides nothing, and get a little closer where I make a point. The views I chose while filming are hints: change them where something else works better. Few and calm changes, at the beginning of sentences. Do not cut anything. Check the result with check_video.'
  },
  { name: 'Calm it down', hint: 'Fewer and longer zooms', wish: 'There is too much movement. Make fewer, longer and calmer zooms, but keep those that viewers need to read something.' },
  {
    name: 'Make shorts', hint: 'The best parts as vertical videos of their own; this one stays as it is',
    wish: 'Find the best one to three parts of this video for shorts and make each one with make_short, 30 to 60 seconds long. Each has to make sense by itself, begin with a sentence that catches people, and not end in the middle of one. Fewer good ones are better than three. If there are no captions yet, make them first, and leave them switched off in this video if I had none. Look at each short at several moments and repair what the narrow picture misses. Do not change this video otherwise, and do not export. Tell me what each one is about and how long it is.'
  },
  {
    name: 'Speed up waiting', hint: 'Installing, loading and building go by quickly',
    wish: 'Find the parts where I only wait for something, like installing, loading or building, and let them go by faster with speeds, so that each is over in about three seconds. Not where I speak or show something. Change nothing else.'
  }
]

const DOING: Partial<Record<string, string>> = {
  get_recording: 'Reading what you said and did', listen: 'Listening to how you said it', look: 'Looking at the video', check_video: 'Checking the whole video', edit: 'Changing the video', undo: 'Taking something back',
  make_captions: 'Listening to what you said', make_short: 'Making a short', make_version: 'Making another version', save_picture: 'Saving a picture', styles: 'Looking at your styles', export: 'Making the video', cancel_job: 'Stopping a job', preferences: 'Noting what you like'
}

export type AssistantNews =
  | { kind: 'session'; id: string; reached: boolean }
  /** in a few words for the user */
  | { kind: 'doing'; what: string }
  | { kind: 'end'; answer: string; failed: boolean }

const object = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

/** One line of what Claude Code or Antigravity reports while it works. Whatever is not known here does not matter. */
export function readNews(line: string, program: AssistantId = 'claude'): AssistantNews[] {
  let m: Record<string, unknown>
  try {
    m = object(JSON.parse(line))
  } catch {
    return []
  }
  if (program === 'agy') return readAgyNews(m)
  if (m.type === 'system' && m.subtype === 'init' && typeof m.session_id === 'string') {
    const ours = (Array.isArray(m.mcp_servers) ? m.mcp_servers : []).map(object).find((s) => s.name === 'zoomies')
    return [{ kind: 'session', id: m.session_id, reached: ours !== undefined && ours.status !== 'failed' }]
  }
  if (m.type === 'assistant') {
    const { content } = object(m.message)
    return (Array.isArray(content) ? content : []).map(object).flatMap((c): AssistantNews[] => {
      // waiting for a job is still the same thing to do
      const what = c.type === 'tool_use' && typeof c.name === 'string' ? DOING[c.name.replace(/^mcp__zoomies__/, '')] : undefined
      return what ? [{ kind: 'doing', what }] : []
    })
  }
  if (m.type === 'result') {
    const answer = typeof m.result === 'string' ? m.result.trim() : ''
    return [{ kind: 'end', answer, failed: m.is_error === true || m.subtype !== 'success' }]
  }
  return []
}

function readAgyNews(m: Record<string, unknown>): AssistantNews[] {
  if (m.event === 'init') {
    const id = typeof m.conversation_id === 'string' ? m.conversation_id : ''
    const init = object(m.init)
    const tools = Array.isArray(init.tools) ? init.tools : null
    const reached = tools === null || tools.some((t) => typeof t === 'string' && (/^mcp_zoomies(_editor)?_/.test(t) || t === 'call_mcp_tool'))
    if (id || !reached) return [{ kind: 'session', id, reached }]
    return []
  }
  if (m.event === 'step_update') {
    const step = object(m.step_update)
    if (step.step_type !== 'tool') return []
    const info = object(step.tool_info)
    const raw = typeof step.tool_name === 'string' ? step.tool_name : typeof info.name === 'string' ? info.name : ''
    let name = ''
    if (raw === 'call_mcp_tool') {
      const params = object(info.parameters)
      const server = typeof params.ServerName === 'string' ? params.ServerName : ''
      if ((!server || server === AGY_MCP_SERVER || server === 'zoomies') && typeof params.ToolName === 'string') name = params.ToolName
    } else {
      name = raw.replace(/^mcp_(?:zoomies_editor|zoomies)_/, '').replace(/^mcp__zoomies__/, '')
    }
    const what = DOING[name]
    return what ? [{ kind: 'doing', what }] : []
  }
  if (m.event === 'result') {
    const res = object(m.result)
    const failed = res.status !== 'SUCCESS'
    const error = typeof res.error === 'string' ? res.error.trim() : ''
    const response = typeof res.response === 'string' ? res.response.trim() : ''
    return [{ kind: 'end', answer: failed ? (error || response) : response, failed }]
  }
  return []
}

/** Why it did not work, in words that say what to do about it. */
export function assistantProblem(said: string, program: AssistantId = 'claude'): string {
  if (program === 'agy') {
    if (/not logged in|not authenticated|authentication required|not signed in|agy login|\/login|invalid api key|authentication|oauth/i.test(said)) {
      return 'Antigravity is not signed in. Open a terminal, type agy login, sign in, and try again.'
    }
    if (/unknown option|unknown argument|unknown flag|flag provided but not defined/i.test(said)) {
      return 'This Antigravity CLI is too old for Zoomies. Open a terminal, type agy update, and try again.'
    }
    if (/limit|quota/i.test(said)) return `Antigravity says: ${said.slice(0, 300)}`
    return said ? `Antigravity stopped: ${said.slice(0, 300)}` : 'Antigravity stopped without saying why.'
  }
  if (/not logged in|\/login|invalid api key|authentication|oauth/i.test(said)) return 'Claude Code is not signed in. Open a terminal, type claude, sign in, and try again.'
  if (/unknown option|unknown argument/i.test(said)) return 'This Claude Code is too old for Zoomies. Open a terminal, type claude update, and try again.'
  if (/limit/i.test(said)) return `Claude Code says: ${said.slice(0, 300)}`
  return said ? `Claude Code stopped: ${said.slice(0, 300)}` : 'Claude Code stopped without saying why.'
}
