import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { isDone, MOST_PLAN_IDEA, MOST_PLAN_TITLE, nextPlan, planTitle, type PlanChange, type PlanState, type VideoPlan } from '../shared/plans'
import { parseNote, parseTopics, type Topic } from '../shared/recorder/topics'
import { api, dateOf, failed, library, openEditor, page, plans, settingsAt } from './store'
import { summaryOf, TopicKeysHint, TopicsEditor } from './topicsDialog'
import { Icon, IconButton, Segmented } from './ui'

/** id of the plan that is open */
export const openPlan = signal<string | null>(null)

const STATES: ReadonlyArray<{ value: PlanState; label: string }> = [
  { value: 'idea', label: 'Idea' }, { value: 'planned', label: 'Planned' }, { value: 'filmed', label: 'Filmed' }, { value: 'published', label: 'Published' }
]
const change = async (ask: PlanChange): Promise<boolean> => {
  try {
    plans.value = await api.changePlans(ask)
    return true
  } catch (e) {
    failed('Could not save your planned videos.')(e)
    return false
  }
}
const NEW_TITLE = 'New video'
const addPlan = async (): Promise<void> => {
  // a new one is always the last
  if (await change({ add: [{ title: NEW_TITLE }] })) openPlan.value = plans.value.plans.at(-1)?.id ?? null
}

function PlanCard({ plan }: { plan: VideoPlan }) {
  const next = plans.value.next === plan.id
  const topics = parseTopics(plan.topics)
  const count = topics.length
  const about = [STATES.find((s) => s.value === plan.state)!.label, count > 0 ? `${count} ${count === 1 ? 'topic' : 'topics'}` : '', plan.by ? `from ${plan.by}` : ''].filter(Boolean).join(' · ')
  return (
    <article class="plan" data-next={next}>
      <button type="button" class="plan-open" onClick={() => (openPlan.value = plan.id)}>{plan.title}</button>
      {plan.idea.trim() && <p class="plan-idea">{plan.idea}</p>}
      {count > 0 && <p class="plan-topics fine">{topics.map((t) => t.title).join(' → ')}</p>}
      <div class="plan-foot">
        <span class="fine" title={about}>{about}</span>
        {next ? <span class="plan-now">Filmed next</span>
          : !isDone(plan) && <button type="button" class="button" title="The recorder shows its topics in your next recording" onClick={() => void change({ film_next: plan.id })}>Film next</button>}
      </div>
    </article>
  )
}

/** The videos the user wants to make: a page of the menu. */
export function Plans() {
  const [done, setDone] = useState(false)
  const { plans: all, next } = plans.value
  const finished = all.filter(isDone)
  // the one that is filmed next is in front, even when it is filmed again
  const waiting = all.filter((p) => !isDone(p) || p.id === next).sort((a, b) => Number(b.id === next) - Number(a.id === next) || Number(b.state === 'planned') - Number(a.state === 'planned'))
  const showDone = done && finished.length > 0
  const shown = showDone ? [...finished].reverse() : waiting
  return (
    <section class="plans">
      <header class="page-head">
        <h1>Planned</h1>
        {finished.length > 0 && (
          <Segmented
            label="Which videos" value={showDone ? 'done' : 'waiting'}
            options={[{ value: 'waiting', label: `To film ${waiting.length}` }, { value: 'done', label: `Done ${finished.length}` }]}
            onChange={(v) => setDone(v === 'done')}
          />
        )}
        <button type="button" class="button quiet connect-ai" title="An AI program you already use can write plans into this list" onClick={() => (settingsAt.value = 'ai')}><Icon name="layers" />Connect your AI</button>
        <button type="button" class="button" onClick={() => void addPlan()}><Icon name="plus" />New video</button>
      </header>
      {shown.length > 0 ? <div class="plan-list">{shown.map((p) => <PlanCard key={p.id} plan={p} />)}</div> : (
        <p class="plans-none">Write down what you want to film and what to say. You see the topics while you record, and they are never in the video.</p>
      )}
    </section>
  )
}

const SAVE_MS = 500
/**
 * A field that saves itself a moment after the last key, or, with `late`, when it is left.
 * What an AI program writes meanwhile appears in it, unless the user is typing there.
 */
function useSaved(value: string, save: (text: string) => void, late = false) {
  const [draft, setDraft] = useState(value)
  const known = useRef(value)
  const waiting = useRef<string | null>(null)
  const timer = useRef(0)
  const saveNow = useRef(save)
  saveNow.current = save
  const flush = (): void => {
    window.clearTimeout(timer.current)
    const text = waiting.current
    waiting.current = null
    if (text === null || text === known.current) return
    known.current = text
    saveNow.current(text)
  }
  useEffect(() => {
    if (value === known.current || waiting.current !== null) return
    known.current = value
    setDraft(value)
  }, [value])
  useEffect(() => flush, [])
  return {
    draft, flush,
    write(text: string): void {
      setDraft(text)
      waiting.current = text
      window.clearTimeout(timer.current)
      if (!late) timer.current = window.setTimeout(flush, SAVE_MS)
    }
  }
}

const Snippet = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <button type="button" class="viewer-snippet" title="Copy" onClick={() => void api.copyText(text).then(() => setCopied(true), failed('Could not copy it.'))}>
      <Icon name={copied ? 'check' : 'copy'} size={14} /><code>{text}</code>
    </button>
  )
}
const WebLink = ({ url, label }: { url: string; label: string }) => (
  <button type="button" class="link" title={url} onClick={() => void api.openLink(url).catch(failed('Could not open the link.'))}>{label}</button>
)

/** One topic, large, with its links and snippets working, as the user has it beside them while filming. */
function Viewer({ topics, at, onAt }: { topics: Topic[]; at: number; onAt(index: number): void }) {
  const topic = topics[at]
  if (!topic) {
    return (
      <div class="viewer-empty">
        <Icon name="chapters" size={28} />
        <p>Add your first topic on the left. Here you see it the way you will have it in front of you while filming.</p>
      </div>
    )
  }
  return (
    <>
      <article class="viewer-topic" key={at}>
        <span class="fine tabular">Topic {at + 1} of {topics.length}</span>
        <h2>{topic.title}</h2>
        {topic.notes.length > 0 ? (
          <ul>
            {topic.notes.map((text, i) => {
              const note = parseNote(text)
              return (
                <li key={i} data-kind={note.kind}>
                  {note.kind === 'link' ? <WebLink {...note} /> : note.kind === 'snippet' ? <Snippet text={note.text} />
                    : note.parts.map((p, k) => (p.kind === 'link' ? <WebLink key={k} {...p} /> : p.kind === 'snippet' ? <Snippet key={k} text={p.text} /> : p.text))}
                </li>
              )
            })}
          </ul>
        ) : <p class="fine">No talking points yet.</p>}
      </article>
      <nav class="viewer-steps" aria-label="Go through the topics">
        <button type="button" class="button" disabled={at === 0} onClick={() => onAt(at - 1)}>Back</button>
        <button type="button" class="button viewer-next" disabled={at === topics.length - 1} onClick={() => onAt(at + 1)}>
          <span>{topics[at + 1] ? `Next: ${topics[at + 1]!.title}` : 'Last topic'}</span>
        </button>
      </nav>
    </>
  )
}

const closePlan = (): void => { openPlan.value = null } // what is not saved yet is saved on the way out
/** To Record, where screen, microphone and camera are chosen, with this plan as the next recording. */
const filmPlan = async (id: string): Promise<void> => {
  if (plans.value.next === id || (await change({ film_next: id }))) {
    page.value = 'record'
    closePlan()
  }
}

/** The plan that is open, if it is still there. */
export const planOpen = (): VideoPlan | null => plans.value.plans.find((p) => p.id === openPlan.value) ?? null

/** What the title bar holds while a plan is open. */
export function PlanBar({ plan }: { plan: VideoPlan }) {
  const next = plans.value.next === plan.id
  return (
    <>
      <button type="button" class="back" onClick={closePlan}><Icon name="back" size={18} />{page.value === 'planned' ? 'Planned' : 'Back'}</button>
      <span class="settings-title">Plan your video</span>
      <span class="grow" />
      {next && <button type="button" class="button quiet" onClick={() => void change({ film_next: '' })}>Do not film next</button>}
      <button type="button" class="button primary" title="Choose screen, microphone and camera, then record. Its topics are shown to you while you film." onClick={() => void filmPlan(plan.id)}>
        {isDone(plan) && !next ? 'Film again' : 'Film this'}
      </button>
    </>
  )
}

/** A whole page to get a video ready: writing on the left, on the right what the user will see while filming. */
export function PlanPage({ plan }: { plan: VideoPlan }) {
  const { id } = plan
  const [removing, setRemoving] = useState(false)
  const [at, setAt] = useState(0)
  const name = useRef<HTMLInputElement>(null)
  useEffect(() => { if (plan.title === NEW_TITLE) name.current?.select() }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // out of the field first, so that a word half written is not left behind
      if (document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea')) document.activeElement.blur()
      else closePlan()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const title = useSaved(plan.title, (text) => { if (planTitle(text)) void change({ change: [{ id, title: text }] }) }, true)
  const idea = useSaved(plan.idea, (text) => void change({ change: [{ id, idea: text }] }))
  // nothing but dashes on the way to a first topic is no list yet
  const topics = useSaved(plan.topics, (text) => { if (!text.trim() || parseTopics(text).length > 0) void change({ change: [{ id, topics: text }] }) })
  const list = parseTopics(topics.draft)
  const shown = Math.min(at, Math.max(0, list.length - 1))
  const films = plan.recordings.flatMap((name) => library.value?.find((r) => r.dir.split(/[\\/]/).at(-1) === name) ?? [])
  const remove = async (): Promise<void> => {
    for (const f of [title, idea, topics]) f.flush()
    if (await change({ remove: [id] })) closePlan()
  }
  return (
    <main class="plan-page">
      <section class="plan-write topics" aria-label="Plan">
        <input
          class="plan-title" aria-label="Title" maxLength={MOST_PLAN_TITLE} value={title.draft}
          ref={name}
          onInput={(e) => title.write(e.currentTarget.value)} onBlur={() => { if (!planTitle(title.draft)) title.write(plan.title); title.flush() }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <Segmented label="How far it is" value={plan.state} options={STATES} onChange={(state) => void change({ change: [{ id, state }] })} />
        <div class="field">
          <h3>What it is about</h3>
          <textarea
            class="plan-idea-field" rows={3} maxLength={MOST_PLAN_IDEA} aria-label="Idea" placeholder="What is it about, for whom, and why is it worth making?"
            value={idea.draft} onInput={(e) => idea.write(e.currentTarget.value)}
          />
        </div>
        <TopicsEditor value={topics.draft} onChange={topics.write} at={shown} onAt={setAt}>
          {(modes) => <div class="plan-sub"><h3>What you talk about</h3>{modes}</div>}
        </TopicsEditor>
        <footer>
          {removing ? (
            <>
              <span class="path">Delete this plan? Its recordings stay.</span>
              <button type="button" class="button" onClick={() => setRemoving(false)}>Keep it</button>
              <button type="button" class="button danger" onClick={() => void remove()}>Delete</button>
            </>
          ) : (
            <>
              <span class="path tabular">{summaryOf(list)}</span>
              <IconButton icon="trash" label="Delete this plan" onClick={() => setRemoving(true)} />
            </>
          )}
        </footer>
      </section>
      <section class="plan-view" aria-label="While you film">
        <header>
          <h3>While you film</h3>
          <span class="fine">Only you see this. It is never in the video.</span>
        </header>
        <div class="viewer"><Viewer topics={list} at={shown} onAt={setAt} /></div>
        {list.length > 0 && (
          <>
            <ol class="rundown" aria-label="All topics">
              {list.map((t, i) => (
                <li key={i}>
                  <button type="button" aria-current={i === shown ? 'step' : undefined} onClick={() => setAt(i)}>
                    <span class="tabular">{i + 1}</span><b>{t.title}</b>
                  </button>
                </li>
              ))}
            </ol>
            <TopicKeysHint />
          </>
        )}
        {films.length > 0 && (
          <div class="plan-films">
            <h3>Filmed</h3>
            <div>
              {films.map((r) => (
                <button key={r.dir} type="button" onClick={() => void openEditor(r.dir)}>
                  <span class="plan-film">{r.poster ? <img src={r.poster} alt="" loading="lazy" /> : <Icon name="play" />}</span>
                  <span>{r.title || plan.title}</span>
                  <small>{dateOf(r.manifest.createdAt)}</small>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </main>
  )
}

/** On the page Record, under the recorder: which video the next recording is. */
export function FilmingNext() {
  const plan = nextPlan(plans.value)
  if (!plan) return null
  return (
    <p class="hint filming-next">
      Next recording: <button type="button" class="link" onClick={() => (openPlan.value = plan.id)}>{plan.title}</button>
    </p>
  )
}
