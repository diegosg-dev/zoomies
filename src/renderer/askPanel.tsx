import { useEffect, useRef, useState } from 'preact/hooks'
import { ASSISTANT_NAME, MOST_WISH, READY_WISHES } from '../shared/ai/assistant'
import { MOST_PREFERENCE, MOST_PREFERENCES, nextId, type Preference } from '../shared/ai/preferences'
import { NEXT_ROUND } from '../shared/ai/standard'
import type { WishSummary } from '../shared/ai/summary'
import { clock } from '../shared/edit/timeAxis'
import { MOST_COMMENT, type VideoComment } from '../shared/recording/types'
import type { Asked, EditorSession } from './editorSession'
import { api, availableAssistants, currentAssistant, currentAssistantName, failed, refreshAssistants, remember, settings } from './store'
import { Group, Icon, IconButton, Segmented, Switch } from './ui'

/** This many changes are seen at once; a first cut can have dozens. */
const FIRST_CHANGES = 6
/** a cut is best judged by hearing what comes before it */
const RUN_UP_SEC = 1

/** What a wish has done: enough to look through a round without watching all of it. */
function Did({ session, summary: { counts, length, changes } }: { session: EditorSession; summary: WishSummary }) {
  const [all, setAll] = useState(false)
  if (counts.length === 0 && changes.length === 0) return null
  const shown = all ? changes : changes.slice(0, FIRST_CHANGES)
  return (
    <div class="did">
      <p class="fine">{[...counts, ...(length ? [`${clock(length.from)} → ${clock(length.to)}`] : [])].join(' · ')}</p>
      {shown.length > 0 && (
        <ul class="notes">
          {shown.map((c, i) => (
            <li class="note" key={i}>
              {c.at === null ? <span class="tabular">All</span>
                : <button type="button" class="tabular" title="Go there" onClick={() => session.player.value?.seekMoment(Math.max(0, c.at! - RUN_UP_SEC))}>{place(session, c.at)}</button>}
              <div>{c.text}</div>
            </li>
          ))}
        </ul>
      )}
      {changes.length > FIRST_CHANGES && <button type="button" class="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${changes.length}`}</button>}
    </div>
  )
}

function Answer({ session, asked, last }: { session: EditorSession; asked: Asked; last: boolean }) {
  return (
    <li class="asked" data-state={asked.state}>
      <p class="wish">{asked.name ?? asked.wish}</p>
      {asked.state === 'working' && (
        <div class="doing" role="status">
          <i /><span>{asked.doing}…</span>
          <button type="button" class="button quiet" onClick={() => void api.stopAssistant()}>Stop</button>
        </div>
      )}
      {asked.answer && <p class="answer">{asked.answer}</p>}
      {asked.takenBack ? <p class="fine">Taken back.</p> : asked.state !== 'working' && asked.summary && <Did session={session} summary={asked.summary} />}
      {last && session.canTakeBack.value && (
        <button type="button" class="button" title="Takes back everything this wish changed" onClick={() => session.undo()}><Icon name="undo" />Undo all of it</button>
      )}
    </li>
  )
}

/** A field that is as high as its text. Enter is done, Escape leaves it as it was. */
function Line({ text, label, most, onSave }: { text: string; label: string; most: number; onSave(text: string): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <textarea
      class="line" rows={1} maxLength={most} value={draft ?? text} aria-label={label}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onBlur={() => {
        const next = draft?.trim()
        setDraft(null)
        if (next && next !== text) onSave(next)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setDraft(null)
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
        e.preventDefault()
        e.currentTarget.blur()
      }}
    />
  )
}

/** where a moment is in the finished video */
const place = (session: EditorSession, t: number): string => clock(session.timeline.value?.toNew(t) ?? t)

function CommentRow({ session, comment: c }: { session: EditorSession; comment: VideoComment }) {
  const at = place(session, c.start)
  return (
    <li class="note" data-done={!!c.answer}>
      <button type="button" class="tabular" title="Go there" onClick={() => session.player.value?.seekMoment(c.start)}>{at}</button>
      <div>
        <Line text={c.text} label={`Comment at ${at}`} most={MOST_COMMENT} onSave={(text) => session.reopenComment(c, text)} />
        {c.answer && <p class="fine">{c.answer}</p>}
      </div>
      {c.answer && <IconButton icon="refresh" label="Not right yet: open it again for the next round" onClick={() => session.reopenComment(c)} />}
      <IconButton icon="x" label="Remove this comment" onClick={() => session.deleteComment(c)} />
    </li>
  )
}

/** What is wrong at which moment. All of it goes back to Claude with one press. */
function Comments({ session, canAsk }: { session: EditorSession; canAsk: boolean }) {
  const all = session.project.value.comments ?? []
  const writing = session.commenting.value
  const draft = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!writing) return
    draft.current?.focus()
    draft.current?.form?.scrollIntoView({ block: 'nearest' }) // with its buttons
  }, [writing])
  const [from, to] = writing ? [place(session, writing.start), place(session, writing.end ?? writing.start)] : ['', '']
  const ready = canAsk && (session.aiWasHere.value || session.openComments.value.length > 0)
  const name = currentAssistantName.value
  return (
    <Group title="Comments">
      {all.length === 0 && !writing && <p class="fine">Watch the video, stop where something is wrong and press M. {name} works through all of them in the next round, and respects what you changed by hand.</p>}
      {all.length > 0 && <ul class="notes">{all.map((c) => <CommentRow key={c.id} session={session} comment={c} />)}</ul>}
      {writing ? (
        <form class="comment-new" onSubmit={(e) => { e.preventDefault(); session.addComment(draft.current?.value ?? '') }}>
          <textarea
            ref={draft} rows={2} maxLength={MOST_COMMENT} aria-label="New comment"
            placeholder={`What should change ${from === to ? `at ${from}` : `from ${from} to ${to}`}?`}
            onKeyDown={(e) => {
              if (e.key === 'Escape') session.commenting.value = null
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
              e.preventDefault()
              session.addComment(e.currentTarget.value)
            }}
          />
          <div class="row-end">
            <button type="button" class="button quiet" onClick={() => (session.commenting.value = null)}>Cancel</button>
            <button type="submit" class="button">Add</button>
          </div>
        </form>
      ) : <button type="button" class="button wide" title="M" onClick={() => session.beginComment()}><Icon name="comment" />Comment here</button>}
      {ready && !writing && (
        <button type="button" class="button primary wide next-round" disabled={session.asking.value} title={NEXT_ROUND.hint} onClick={() => void session.nextRound()}>
          <Icon name="refresh" />{NEXT_ROUND.name}
        </button>
      )}
      {all.some((c) => c.answer) && <button type="button" class="button quiet" onClick={() => session.clearAnswered()}>Remove the answered ones</button>}
    </Group>
  )
}

/** What Claude keeps to in every video: written by the user, or noted by Claude from what they said. */
function Preferences() {
  const s = settings.value
  const [draft, setDraft] = useState('')
  if (!s) return null
  const all = s.preferences
  const save = (preferences: Preference[]): void => remember({ preferences })
  const add = (): void => {
    if (!draft.trim()) return
    save([...all, { id: nextId(all), text: draft }])
    setDraft('')
  }
  return (
    <Group title="What you like, in every video">
      {all.length > 0 && (
        <ul class="notes likes">
          {all.map((p) => (
            <li class="note" key={p.id}>
              <div>
                <Line text={p.text} label="What you like" most={MOST_PREFERENCE} onSave={(text) => save(all.map((x) => (x.id === p.id ? { id: p.id, text } : x)))} />
                {p.by && <p class="fine">Noted by {p.by}</p>}
              </div>
              <IconButton icon="x" label="Forget this" onClick={() => save(all.filter((x) => x.id !== p.id))} />
            </li>
          ))}
        </ul>
      )}
      {all.length < MOST_PREFERENCES && (
        <input
          class="like-new" value={draft} maxLength={MOST_PREFERENCE} aria-label="Add something you like" placeholder={all.length > 0 ? 'Add another' : 'For example: never cut my greeting'}
          onInput={(e) => setDraft(e.currentTarget.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) add() }}
        />
      )}
      <p class="fine">{currentAssistantName.value} keeps to these. When you tell it “I prefer …” or “never …”, it adds it here by itself.</p>
      <Switch on={s.editNew} label="First cut by itself" hint={`${currentAssistantName.value} begins as soon as a new recording is finished`} onChange={(editNew) => remember({ editNew })} />
    </Group>
  )
}

/** Say what should change; the user's own AI program does it, and the video changes while they watch. */
export function Ask({ session }: { session: EditorSession }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const asked = session.asked.value
  const working = session.asking.value
  const now = asked.at(-1)
  const installed = availableAssistants.value
  const active = currentAssistant.value
  const name = currentAssistantName.value
  useEffect(() => {
    void refreshAssistants().catch(failed('Could not look for AI programs.'))
    if (!session.commenting.value) field.current?.focus()
  }, [])
  // the answer first, and right under it the comments it is about
  const talk = useRef<HTMLOListElement>(null)
  useEffect(() => { talk.current?.lastElementChild?.scrollIntoView({ block: 'start' }) }, [now?.state, asked.length])
  // before the first cut there is nothing to comment on yet
  const reviewing = session.aiWasHere.value || session.commenting.value !== null || (session.project.value.comments ?? []).length > 0
  const send = (): void => {
    const wish = session.wish.value.trim()
    if (!wish || working) return
    session.wish.value = ''
    void session.ask(wish)
  }
  const copy = <button type="button" class="button wide" title="Copies a request for Claude Code, Antigravity, or another AI program. Its changes appear here, and you can undo them." onClick={() => void session.copyRequest()}><Icon name="copy" />Copy for another AI program</button>
  if (installed !== null && installed.length === 0) {
    return (
      <>
      <Group>
        <p>Say what should change, and an AI program edits the video while you watch. For that, Claude Code or Antigravity has to be on this computer, and neither was found.</p>
        <p class="fine">Install Claude Code from claude.com/claude-code (then run claude) or Antigravity from antigravity.google (then run agy login), sign in, and come back here.</p>
        <button type="button" class="button wide" onClick={() => void refreshAssistants().catch(failed('Could not look for AI programs.'))}><Icon name="refresh" />Look again</button>
        {copy}
      </Group>
      <Comments session={session} canAsk={false} />
      <Preferences />
      </>
    )
  }
  return (
    <>
      {asked.length > 0 && <ol class="talk" ref={talk}>{asked.map((a, i) => <Answer key={i} session={session} asked={a} last={i === asked.length - 1} />)}</ol>}
      {reviewing && <Comments session={session} canAsk />}
      <Group>
        {installed && installed.length > 1 && active && (
          <Segmented
            label="AI program" value={active} disabled={working}
            options={installed.map((id) => ({ value: id, label: ASSISTANT_NAME[id] }))}
            onChange={(assistant) => remember({ assistant })}
          />
        )}
        <form class="ask" onSubmit={(e) => { e.preventDefault(); send() }}>
          <textarea
            ref={field} rows={3} maxLength={MOST_WISH} value={session.wish.value} aria-label="What should change?"
            placeholder={asked.length > 0 ? 'And now?' : 'What should change? “This” is what you have selected.'}
            onInput={(e) => (session.wish.value = e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
              e.preventDefault()
              send()
            }}
          />
          <button type="submit" class="button primary" disabled={working || !session.wish.value.trim()}>{working ? 'Working…' : 'Change it'}</button>
        </form>
        {asked.length === 0 && (
          <div class="ready">
            {READY_WISHES.map((w) => (
              <button type="button" key={w.name} disabled={working} onClick={() => void session.ask(w.wish, w.name)}><b>{w.name}</b><small>{w.hint}</small></button>
            ))}
          </div>
        )}
        <p class="fine">This uses your own {name} and its limits. What you said, where you clicked and pictures of this video go to {name}. You can go on editing meanwhile.</p>
      </Group>
      {!reviewing && <Comments session={session} canAsk />}
      <Preferences />
      {copy}
    </>
  )
}
