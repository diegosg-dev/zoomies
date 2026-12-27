import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { isDone, MOST_PLAN_IDEA, MOST_PLAN_TITLE, planTitle, type PlanChange, type PlanState, type VideoPlan } from '../shared/plans'
import { parseTopics } from '../shared/recorder/topics'
import { api, dateOf, failed, library, openEditor, plans } from './store'
import { summaryOf, TopicKeysHint, TopicsEditor } from './topicsDialog'
import { Dialog, Icon, IconButton, Segmented } from './ui'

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
  const count = parseTopics(plan.topics).length
  const about = [STATES.find((s) => s.value === plan.state)!.label, count > 0 ? `${count} ${count === 1 ? 'topic' : 'topics'}` : '', plan.by ? `from ${plan.by}` : ''].filter(Boolean).join(' · ')
  return (
    <article class="plan" data-next={next}>
      <button type="button" class="plan-open" onClick={() => (openPlan.value = plan.id)}>{plan.title}</button>
      {plan.idea.trim() && <p class="plan-idea">{plan.idea}</p>}
      <div class="plan-foot">
        <span class="fine" title={about}>{about}</span>
        {next ? <span class="plan-now">Filmed next</span>
          : !isDone(plan) && <button type="button" class="button" title="The recorder shows its topics in your next recording" onClick={() => void change({ film_next: plan.id })}>Film next</button>}
      </div>
    </article>
  )
}

/** On the start screen, above the recordings. */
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
      <div class="plans-head">
        <h2>Planned videos</h2>
        {finished.length > 0 && (
          <Segmented
            label="Which videos" value={showDone ? 'done' : 'waiting'}
            options={[{ value: 'waiting', label: `To film ${waiting.length}` }, { value: 'done', label: `Done ${finished.length}` }]}
            onChange={(v) => setDone(v === 'done')}
          />
        )}
        <button type="button" class="button" onClick={() => void addPlan()}><Icon name="plus" />New video</button>
      </div>
      {shown.length > 0 ? <div class="plan-list">{shown.map((p) => <PlanCard key={p.id} plan={p} />)}</div> : (
        <p class="plans-none">Write down what you want to film, or ask your AI program: “Suggest five videos and plan them in Zoomies.” You connect it in Settings, under AI programs.</p>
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

function PlanEditor({ plan }: { plan: VideoPlan }) {
  const { id } = plan
  const [removing, setRemoving] = useState(false)
  const name = useRef<HTMLInputElement>(null)
  useEffect(() => { if (plan.title === NEW_TITLE) name.current?.select() }, [])
  const next = plans.value.next === id
  const title = useSaved(plan.title, (text) => { if (planTitle(text)) void change({ change: [{ id, title: text }] }) }, true)
  const idea = useSaved(plan.idea, (text) => void change({ change: [{ id, idea: text }] }))
  // nothing but dashes on the way to a first topic is no list yet
  const topics = useSaved(plan.topics, (text) => { if (!text.trim() || parseTopics(text).length > 0) void change({ change: [{ id, topics: text }] }) })
  const close = (): void => { openPlan.value = null } // what is not saved yet is saved on the way out
  const films = plan.recordings.flatMap((name) => library.value?.find((r) => r.dir.split(/[\\/]/).at(-1) === name) ?? [])
  const remove = async (): Promise<void> => {
    for (const f of [title, idea, topics]) f.flush()
    if (await change({ remove: [id] })) close()
  }
  return (
    <Dialog label="Planned video" class="topics plan-dialog" onClose={close}>
      <header>
        <input
          class="plan-title" aria-label="Title" maxLength={MOST_PLAN_TITLE} value={title.draft}
          ref={name}
          onInput={(e) => title.write(e.currentTarget.value)} onBlur={() => { if (!planTitle(title.draft)) title.write(plan.title); title.flush() }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <IconButton icon="x" label="Close" onClick={close} />
      </header>
      <Segmented label="How far it is" value={plan.state} options={STATES} onChange={(state) => void change({ change: [{ id, state }] })} />
      <textarea
        class="plan-idea-field" rows={3} maxLength={MOST_PLAN_IDEA} aria-label="Idea" placeholder="What is it about, for whom, and why is it worth making?"
        value={idea.draft} onInput={(e) => idea.write(e.currentTarget.value)}
      />
      <TopicsEditor value={topics.draft} onChange={topics.write}>
        {(modes) => <div class="plan-sub"><h3>What you talk about</h3>{modes}</div>}
      </TopicsEditor>
      <TopicKeysHint />
      {films.length > 0 && (
        <div class="plan-films">
          {films.map((r) => (
            <button key={r.dir} type="button" class="button" onClick={() => { close(); void openEditor(r.dir) }}><Icon name="play" size={13} />{r.title ? `${r.title}, ` : ''}{dateOf(r.manifest.createdAt)}</button>
          ))}
        </div>
      )}
      {removing ? (
        <footer>
          <span class="path">Delete this plan? Its recordings stay.</span>
          <button type="button" class="button" onClick={() => setRemoving(false)}>Keep it</button>
          <button type="button" class="button danger" onClick={() => void remove()}>Delete</button>
        </footer>
      ) : (
        <footer>
          <span class="path tabular">{summaryOf(parseTopics(topics.draft))}</span>
          <IconButton icon="trash" label="Delete this plan" onClick={() => setRemoving(true)} />
          <button type="button" class="button" title="The recorder shows its topics in your next recording" onClick={() => void change({ film_next: next ? '' : id })}>
            {next ? 'Do not film next' : isDone(plan) ? 'Film again' : 'Film next'}
          </button>
          <button type="button" class="button primary" onClick={close}>Done</button>
        </footer>
      )}
    </Dialog>
  )
}

export function PlanDialog() {
  const plan = plans.value.plans.find((p) => p.id === openPlan.value)
  return plan ? <PlanEditor key={plan.id} plan={plan} /> : null
}
