import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { TOPIC_KEYS } from '../shared/ipc'
import { MOST_TOPICS_TEXT, parseTopics } from '../shared/recorder/topics'
import { api, failed, topics as text } from './store'
import { Dialog, Icon, IconButton, Keys } from './ui'

const open = signal(false)

const EXAMPLE = `Welcome
What is new
  show the timeline first
  https://example.com/changes
Goodbye`

/** In the bar of the start screen. */
export function TopicsButton() {
  const count = parseTopics(text.value).length
  return (
    <button type="button" class="dock-item" data-on={count > 0} title="What you want to talk about. You see it while recording, the video does not." onClick={() => (open.value = true)}>
      <Icon name="chapters" size={18} />
      <span class="dock-text tabular">{count > 0 ? `${count} ${count === 1 ? 'topic' : 'topics'}` : 'Topics'}</span>
    </button>
  )
}

function List() {
  const [draft, setDraft] = useState(text.value)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => field.current?.focus(), [])
  const close = (): void => {
    if (draft !== text.value) void api.saveTopics(draft).catch(failed('Could not save your topics.'))
    open.value = false
  }
  const topics = parseTopics(draft)
  return (
    <Dialog label="Topics" class="topics" onClose={close}>
      <header>
        <h2>What you talk about</h2>
        <IconButton icon="x" label="Close" onClick={close} />
      </header>
      <p>One topic on each line. Notes and links go under it, with a space in front. You see them while recording; they are never in the video.</p>
      <textarea ref={field} value={draft} rows={11} maxLength={MOST_TOPICS_TEXT} spellcheck={false} placeholder={EXAMPLE} aria-label="Topics" onInput={(e) => setDraft(e.currentTarget.value)} />
      <p class="fine">
        <Keys keys={TOPIC_KEYS.next} /> goes to the next topic while you record, <Keys keys={TOPIC_KEYS.back} /> one back. Each becomes a chapter.
      </p>
      <footer>
        <span class="path">{topics.length === 0 ? 'No topics' : `${topics.length} ${topics.length === 1 ? 'topic' : 'topics'}`}</span>
        {draft && <button type="button" class="button quiet" onClick={() => setDraft('')}>Clear</button>}
        <button type="button" class="button primary" onClick={close}>Done</button>
      </footer>
    </Dialog>
  )
}

export const TopicsDialog = () => (open.value ? <List /> : null)
