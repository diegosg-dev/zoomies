import { signal } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { TOPIC_KEYS } from '../shared/ipc'
import {
  formatTopics,
  MOST_TOPICS_TEXT,
  parseNote,
  parseTopics,
  TOPIC_TEMPLATES,
  topicLinks,
  topicSnippets,
  type Topic
} from '../shared/recorder/topics'
import { nextPlan } from '../shared/plans'
import { openPlan } from './plans'
import { api, failed, plans, topics as text } from './store'
import { Dialog, Icon, IconButton, Keys, Segmented } from './ui'

const open = signal(false)

const EXAMPLE = `Hook
  what this is and why it matters
  [Release notes](https://example.com/changes)

Show the editor
  walk through the timeline
  \`npm run dev\`

Wrap up
  one takeaway to camera`

type Mode = 'cards' | 'text'

/** In the bar of the start screen: the plan that is filmed next, or the list without one. */
export function TopicsButton() {
  const plan = nextPlan(plans.value)
  const count = parseTopics(plan ? plan.topics : text.value).length
  return (
    <button
      type="button" class="dock-item" data-on={count > 0 || plan !== null}
      title={plan ? `Filmed next: ${plan.title}` : 'What you want to talk about, with links and snippets. You see it while recording, the video does not.'}
      onClick={() => { if (plan) openPlan.value = plan.id; else open.value = true }}
    >
      <Icon name="chapters" size={18} />
      <span class="dock-text tabular plan-name">{plan ? plan.title : count > 0 ? `${count} ${count === 1 ? 'topic' : 'topics'}` : 'Topics'}</span>
    </button>
  )
}

export function summaryOf(list: Topic[]): string {
  const valid = list.filter((t) => t.title.trim().length > 0)
  if (valid.length === 0) return 'No topics'
  const links = valid.reduce((n, t) => n + topicLinks(t).length, 0)
  const snippets = valid.reduce((n, t) => n + topicSnippets(t).length, 0)
  const points = valid.reduce((n, t) => n + t.notes.filter((note) => note.trim() && parseNote(note).kind === 'point').length, 0)
  const parts = [`${valid.length} ${valid.length === 1 ? 'topic' : 'topics'}`]
  if (points > 0) parts.push(`${points} ${points === 1 ? 'point' : 'points'}`)
  if (links > 0) parts.push(`${links} ${links === 1 ? 'link' : 'links'}`)
  if (snippets > 0) parts.push(`${snippets} ${snippets === 1 ? 'snippet' : 'snippets'}`)
  return parts.join(' · ')
}

function TopicCardEditor({
  topic,
  index,
  total,
  onChange,
  onMove,
  onRemove
}: {
  topic: Topic
  index: number
  total: number
  onChange(next: Topic): void
  onMove(dir: -1 | 1): void
  onRemove(): void
}) {
  const [adding, setAdding] = useState('')
  const commitAdd = (): void => {
    const clean = adding.trim()
    if (!clean) return
    onChange({ ...topic, notes: [...topic.notes, clean] })
    setAdding('')
  }
  const updateNote = (i: number, value: string): void => {
    const notes = topic.notes.slice()
    notes[i] = value
    onChange({ ...topic, notes })
  }
  const removeNote = (i: number): void => {
    onChange({ ...topic, notes: topic.notes.filter((_, k) => k !== i) })
  }
  return (
    <article class="topic-card">
      <div class="topic-card-head">
        <span class="topic-index tabular">{index + 1}</span>
        <input
          type="text"
          class="topic-title-input"
          value={topic.title}
          maxLength={100}
          placeholder="Topic title"
          aria-label={`Topic ${index + 1} title`}
          onInput={(e) => onChange({ ...topic, title: e.currentTarget.value })}
        />
        <div class="topic-card-actions">
          <button type="button" class="icon-button small" title="Move up" aria-label="Move topic up" disabled={index === 0} onClick={() => onMove(-1)}>
            <svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6" /></svg>
          </button>
          <button type="button" class="icon-button small" title="Move down" aria-label="Move topic down" disabled={index === total - 1} onClick={() => onMove(1)}>
            <svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          <button type="button" class="icon-button small" title="Remove topic" aria-label="Remove topic" onClick={onRemove}>
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      {topic.notes.length > 0 && (
        <ul class="topic-note-list">
          {topic.notes.map((note, i) => {
            const parsed = parseNote(note)
            return (
              <li key={i} class="topic-note-row">
                <span class={`topic-kind ${parsed.kind}`} title={parsed.kind === 'link' ? 'Opens in browser while recording' : parsed.kind === 'snippet' ? 'Copies to clipboard in one click' : 'Talking point'}>
                  {parsed.kind === 'link' ? 'Link' : parsed.kind === 'snippet' ? 'Copy' : '•'}
                </span>
                <input
                  type="text"
                  class={`topic-note-input ${parsed.kind}`}
                  value={note}
                  maxLength={400}
                  aria-label={`Material item ${i + 1}`}
                  onInput={(e) => updateNote(i, e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Backspace' && e.currentTarget.value === '') {
                      e.preventDefault()
                      removeNote(i)
                    }
                  }}
                />
                <button type="button" class="topic-note-remove" title="Remove" aria-label="Remove item" onClick={() => removeNote(i)}>
                  <Icon name="x" size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <div class="topic-add-row">
        <input
          type="text"
          class="topic-add-input"
          value={adding}
          maxLength={400}
          placeholder="Add a talking point, https:// link, [Label](url), or `snippet`"
          aria-label="Add material to topic"
          onInput={(e) => setAdding(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitAdd()
            }
          }}
        />
        {adding.trim() && (
          <button type="button" class="button quiet topic-add-btn" onClick={commitAdd}>Add</button>
        )}
      </div>
    </article>
  )
}

/** The topics as cards or as text. `onChange` gets the text; a new `value` from elsewhere takes over. */
export function TopicsEditor({ value, onChange, children }: { value: string; onChange(text: string): void; children: (modes: ComponentChildren) => ComponentChildren }) {
  const [mode, setMode] = useState<Mode>('cards')
  const [draft, setDraft] = useState(value)
  const [cards, setCards] = useState<Topic[]>(() => parseTopics(value))
  const field = useRef<HTMLTextAreaElement>(null)
  /** what was last said or heard; cards may hold more, such as a topic without a name yet */
  const known = useRef(value)

  useEffect(() => {
    if (mode === 'text') field.current?.focus()
  }, [mode])
  useEffect(() => {
    if (value === known.current) return
    known.current = value
    setDraft(value)
    setCards(parseTopics(value))
  }, [value])

  const write = (text: string): void => {
    known.current = text
    setDraft(text)
    onChange(text)
  }

  const syncCards = (next: Topic[]): void => {
    setCards(next)
    write(formatTopics(next))
  }

  const switchMode = (next: Mode): void => {
    if (next === mode) return
    if (next === 'cards') setCards(parseTopics(draft))
    setMode(next)
  }

  const applyTemplate = (tplText: string): void => {
    write(tplText)
    setCards(parseTopics(tplText))
  }

  const addTopic = (): void => {
    const next = [...cards, { title: '', notes: [] }]
    setCards(next)
  }

  const updateCard = (index: number, next: Topic): void => {
    const copy = cards.slice()
    copy[index] = next
    syncCards(copy)
  }

  const moveCard = (index: number, dir: -1 | 1): void => {
    const to = index + dir
    if (to < 0 || to >= cards.length) return
    const copy = cards.slice()
    const [moved] = copy.splice(index, 1)
    copy.splice(to, 0, moved!)
    syncCards(copy)
  }

  const removeCard = (index: number): void => {
    syncCards(cards.filter((_, i) => i !== index))
  }

  return (
    <>
      {children(
        <Segmented
          label="View mode"
          value={mode}
          options={[
            { value: 'cards', label: 'Cards' },
            { value: 'text', label: 'Text' }
          ]}
          onChange={switchMode}
        />
      )}
      {mode === 'cards' ? (
        cards.length === 0 ? (
          <div class="topics-empty">
            <p>Plan what to say, keep links ready to open, and put commands or lines in <code>`backticks`</code> to copy in one click while filming. Never shown in the video.</p>
            <div class="topics-templates">
              <span class="fine">Start from a rundown:</span>
              <div class="topics-template-row">
                {TOPIC_TEMPLATES.map((tpl) => (
                  <button key={tpl.name} type="button" class="button quiet" onClick={() => applyTemplate(tpl.text)}>
                    {tpl.name}
                  </button>
                ))}
                <button type="button" class="button" onClick={addTopic}>
                  <Icon name="plus" size={14} /> Blank topic
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div class="topic-cards">
            {cards.map((topic, i) => (
              <TopicCardEditor
                key={i}
                topic={topic}
                index={i}
                total={cards.length}
                onChange={(next) => updateCard(i, next)}
                onMove={(dir) => moveCard(i, dir)}
                onRemove={() => removeCard(i)}
              />
            ))}
            <button type="button" class="button quiet topic-new-btn" onClick={addTopic}>
              <Icon name="plus" size={15} /> Add topic
            </button>
          </div>
        )
      ) : (
        <>
          <p class="topics-hint">
            One topic on each line. Indent talking points, paste links or <code>[Label](https://...)</code>, and wrap copyable snippets in <code>`backticks`</code>.
          </p>
          <textarea
            ref={field}
            value={draft}
            rows={12}
            maxLength={MOST_TOPICS_TEXT}
            spellcheck={false}
            placeholder={EXAMPLE}
            aria-label="Topics"
            onInput={(e) => write(e.currentTarget.value)}
          />
        </>
      )}
    </>
  )
}

export const TopicKeysHint = () => (
  <p class="fine">
    <Keys keys={TOPIC_KEYS.next} /> next topic, <Keys keys={TOPIC_KEYS.back} /> back — or jump to any topic in the recorder bar. Each becomes a chapter.
  </p>
)

function List() {
  const [draft, setDraft] = useState(text.value)
  const close = (): void => {
    if (draft !== text.value) void api.saveTopics(draft).catch(failed('Could not save your topics.'))
    open.value = false
  }
  return (
    <Dialog label="Topics" class="topics" onClose={close}>
      <TopicsEditor value={draft} onChange={setDraft}>
        {(modes) => (
          <header>
            <h2>What you talk about</h2>
            <div class="topics-head-tools">
              {modes}
              <IconButton icon="x" label="Close" onClick={close} />
            </div>
          </header>
        )}
      </TopicsEditor>
      <TopicKeysHint />
      <footer>
        <span class="path tabular">{summaryOf(parseTopics(draft))}</span>
        {draft.trim().length > 0 && <button type="button" class="button quiet" onClick={() => setDraft('')}>Clear</button>}
        <button type="button" class="button primary" onClick={close}>Done</button>
      </footer>
    </Dialog>
  )
}

export const TopicsDialog = () => (open.value ? <List /> : null)
