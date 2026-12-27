/**
 * What the user wants to talk about, one after the other: a plain text file, so
 * that any editor and any AI program can write it. It is shown beside the
 * recording and never in it; only the titles of topics that were talked about
 * go into the recording, as chapters.
 */
export interface Topic {
  title: string
  /** what to remember, and links */
  notes: string[]
}

const MOST_TOPICS = 100
const MOST_NOTES = 24
export const MOST_TOPICS_TEXT = 50_000

const DASH = /^[-*•]\s+/
const LINK = /^https?:\/\/\S+$/i
const MD_LINK_ONLY = /^\[([^\]]+)\]\((https?:\/\/[^\s<>")]+)\)$/i
const LABELED_LINK = /^([^:\n]{1,60}):\s+(https?:\/\/[^\s<>"]+)$/i
const SNIPPET_ONLY = /^(?:`([^`]+)`|copy:\s*(.+))$/i
const INLINE_TOKEN = /\[([^\]]+)\]\((https?:\/\/[^\s<>")]+)\)|(https?:\/\/[^\s<>"]+)|`([^`]+)`/gi

/**
 * A line is a topic; what is indented under it, begins with a dash or is only a
 * link belongs to it. In a list of nothing but dashes, those are the topics.
 */
export function parseTopics(text: string): Topic[] {
  const lines = text.slice(0, MOST_TOPICS_TEXT).split(/\r?\n/).filter((l) => l.trim().length > 0)
  const indented = (l: string): boolean => /^\s/.test(l)
  const plain = (l: string): boolean => !indented(l) && !DASH.test(l) && !LINK.test(l)
  const dashes = !lines.some(plain)
  const out: Topic[] = []
  for (const line of lines) {
    const words = line.trim()
    const last = out.at(-1)
    if (last && !(plain(line) || (dashes && !indented(line) && DASH.test(line)))) {
      if (last.notes.length < MOST_NOTES) last.notes.push(words.replace(DASH, '').slice(0, 400))
      continue
    }
    // headings and numbers are how people write lists, not part of the name
    const title = words.replace(DASH, '').replace(/^#+\s+/, '').replace(/^\d{1,3}[.)]\s+/, '').trim().slice(0, 100)
    if (title && out.length < MOST_TOPICS) out.push({ title, notes: [] })
  }
  return out
}

/** Turn structured topics back into the plain text file format. */
export function formatTopics(topics: Topic[]): string {
  return topics
    .map((t) => {
      const title = t.title.trim()
      if (!title) return ''
      const notes = t.notes.map((n) => n.trim()).filter(Boolean).map((n) => `  ${n}`)
      return notes.length > 0 ? `${title}\n${notes.join('\n')}` : title
    })
    .filter(Boolean)
    .join('\n\n')
}

/** A readable short label for a raw URL (drops scheme and trailing slash). */
export function shortUrlLabel(url: string): string {
  const clean = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '')
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean
}

export type NoteSpan =
  | { kind: 'text'; text: string }
  | { kind: 'link'; url: string; label: string }
  | { kind: 'snippet'; text: string }

export type ParsedNote =
  | { kind: 'link'; url: string; label: string }
  | { kind: 'snippet'; text: string }
  | { kind: 'point'; parts: NoteSpan[] }

/** Recognize talking points, named/raw links, and copyable snippets in a note line. */
export function parseNote(note: string): ParsedNote {
  const trimmed = note.trim()
  const sn = SNIPPET_ONLY.exec(trimmed)
  if (sn) {
    const text = (sn[1] ?? sn[2] ?? '').trim()
    if (text) return { kind: 'snippet', text }
  }
  const md = MD_LINK_ONLY.exec(trimmed)
  if (md) return { kind: 'link', label: md[1]!.trim(), url: md[2]! }
  const labeled = LABELED_LINK.exec(trimmed)
  if (labeled) return { kind: 'link', label: labeled[1]!.trim(), url: labeled[2]! }
  if (LINK.test(trimmed)) return { kind: 'link', label: shortUrlLabel(trimmed), url: trimmed }

  const parts: NoteSpan[] = []
  let last = 0
  for (const m of trimmed.matchAll(INLINE_TOKEN)) {
    const idx = m.index ?? 0
    if (idx > last) parts.push({ kind: 'text', text: trimmed.slice(last, idx) })
    if (m[1] && m[2]) parts.push({ kind: 'link', label: m[1].trim(), url: m[2] })
    else if (m[3]) parts.push({ kind: 'link', label: shortUrlLabel(m[3]), url: m[3] })
    else if (m[4]) parts.push({ kind: 'snippet', text: m[4] })
    last = idx + m[0].length
  }
  if (last < trimmed.length) parts.push({ kind: 'text', text: trimmed.slice(last) })
  return { kind: 'point', parts: parts.length > 0 ? parts : [{ kind: 'text', text: trimmed }] }
}

/** Every unique URL referenced in a topic's notes. */
export function topicLinks(topic: Topic): string[] {
  const urls: string[] = []
  const add = (url: string): void => {
    if (!urls.includes(url)) urls.push(url)
  }
  for (const n of topic.notes) {
    const parsed = parseNote(n)
    if (parsed.kind === 'link') add(parsed.url)
    else if (parsed.kind === 'point') {
      for (const p of parsed.parts) if (p.kind === 'link') add(p.url)
    }
  }
  return urls
}

/** Every unique copyable snippet referenced in a topic's notes. */
export function topicSnippets(topic: Topic): string[] {
  const out: string[] = []
  const add = (text: string): void => {
    if (!out.includes(text)) out.push(text)
  }
  for (const n of topic.notes) {
    const parsed = parseNote(n)
    if (parsed.kind === 'snippet') add(parsed.text)
    else if (parsed.kind === 'point') {
      for (const p of parsed.parts) if (p.kind === 'snippet') add(p.text)
    }
  }
  return out
}

/** Ready-made filming outlines to start from when the list is empty. */
export const TOPIC_TEMPLATES: ReadonlyArray<{ name: string; text: string }> = [
  {
    name: 'Quick demo',
    text: `Hook
  what this is and why it matters
  start on face, then switch to screen

Show it working
  walk through the main flow live
  \`paste your demo command or prompt here\`

Wrap up
  one takeaway and where to find it
  [Project link](https://example.com)`
  },
  {
    name: 'Walkthrough',
    text: `Intro
  what we are building or covering today

Setup
  open the repo or docs first
  [Docs](https://example.com/docs)

Main part
  key step one
  key step two
  show the result

Summary
  recap what changed and next steps`
  },
  {
    name: 'Reaction & links',
    text: `First take
  why this caught my eye

Source 1
  [Article or post](https://example.com)
  point to highlight on screen

Source 2
  compare with what came before

Verdict
  final thoughts to camera`
  }
]

/** The links in a note, and the words between them. */
export const linkParts = (note: string): Array<{ text: string; link: boolean }> =>
  note.split(/(https?:\/\/[^\s<>"]+)/i).map((text, i) => ({ text, link: i % 2 === 1 })).filter((p) => p.text.length > 0)

/** a topic left sooner than this was only passed on the way to another one */
const PASSED_SEC = 3

/** Where topics were talked about; `sec`: seconds of the recording. */
export function topicChapters(steps: Array<{ sec: number; title: string }>): Array<{ at: number; title: string }> {
  const out: Array<{ at: number; title: string }> = []
  steps.forEach(({ sec, title }, i) => {
    const next = steps[i + 1]
    if ((next && next.sec - sec < PASSED_SEC) || out.at(-1)?.title === title) return
    out.push({ at: sec, title })
  })
  // one chapter for all of the video says nothing
  return out.length > 1 ? out : []
}
