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
const MOST_NOTES = 12
export const MOST_TOPICS_TEXT = 50_000

const DASH = /^[-*•]\s+/
const LINK = /^https?:\/\/\S+$/i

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
      if (last.notes.length < MOST_NOTES) last.notes.push(words.replace(DASH, '').slice(0, 300))
      continue
    }
    // headings and numbers are how people write lists, not part of the name
    const title = words.replace(DASH, '').replace(/^#+\s+/, '').replace(/^\d{1,3}[.)]\s+/, '').trim().slice(0, 100)
    if (title && out.length < MOST_TOPICS) out.push({ title, notes: [] })
  }
  return out
}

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
