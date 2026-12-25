import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { MOST_WISH, READY_WISHES } from '../shared/ai/assistant'
import { MOST_ALWAYS } from '../shared/ipc'
import type { Asked, EditorSession } from './editorSession'
import { api, failed, remember, settings } from './store'
import { Group, Icon, Switch } from './ui'

/** null = not known yet */
const there = signal<boolean | null>(null)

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
      {last && session.canTakeBack.value && (
        <button type="button" class="button" title="Takes back everything this wish changed" onClick={() => session.undo()}><Icon name="undo" />Undo all of it</button>
      )}
    </li>
  )
}

function Always() {
  const s = settings.value
  const [draft, setDraft] = useState<string | null>(null)
  if (!s) return null
  return (
    <Group title="For every video">
      <textarea
        class="ask-always" rows={3} maxLength={MOST_ALWAYS} value={draft ?? s.always} aria-label="What you want in every video"
        placeholder="For example: never cut my greeting. Zoom at most twice." onInput={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => {
          if (draft !== null && draft !== s.always) remember({ always: draft })
          setDraft(null)
        }}
      />
      <Switch on={s.editNew} label="First cut by itself" hint="Claude begins as soon as a new recording is finished" onChange={(editNew) => remember({ editNew })} />
    </Group>
  )
}

/** Say what should change; the user's own Claude Code does it, and the video changes while they watch. */
export function Ask({ session }: { session: EditorSession }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const asked = session.asked.value
  const working = session.asking.value
  const now = asked.at(-1)
  useEffect(() => {
    void api.hasAssistant().then((yes) => (there.value = yes), failed('Could not look for Claude Code.'))
    field.current?.focus()
  }, [])
  // the answer stands right above the field, so both are seen
  useEffect(() => { if (now) field.current?.form?.scrollIntoView({ block: 'end' }) }, [now?.state, asked.length])
  const send = (): void => {
    const wish = session.wish.value.trim()
    if (!wish || working) return
    session.wish.value = ''
    void session.ask(wish)
  }
  const copy = <button type="button" class="button wide" title="Copies a request for Claude Code or another AI program. Its changes appear here, and you can undo them." onClick={() => void session.copyRequest()}><Icon name="copy" />Copy for another AI program</button>
  if (there.value === false) {
    return (
      <Group>
        <p>Say what should change, and Claude edits the video while you watch. For that, Claude Code has to be on this computer, and it was not found.</p>
        <p class="fine">Install it from claude.com/claude-code, open a terminal, type claude and sign in. Then come back here.</p>
        <button type="button" class="button wide" onClick={() => void api.hasAssistant().then((yes) => (there.value = yes))}><Icon name="refresh" />Look again</button>
        {copy}
      </Group>
    )
  }
  return (
    <>
      {asked.length > 0 && <ol class="talk">{asked.map((a, i) => <Answer key={i} session={session} asked={a} last={i === asked.length - 1} />)}</ol>}
      <Group>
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
        <p class="fine">This uses your own Claude Code and its limits. What you said, where you clicked and pictures of this video go to Claude. You can go on editing meanwhile.</p>
      </Group>
      <Always />
      {copy}
    </>
  )
}
