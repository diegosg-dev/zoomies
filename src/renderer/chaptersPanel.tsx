import { useEffect, useRef, useState } from 'preact/hooks'
import { chapterLines, chapterProblem, finishedChapters } from '../shared/edit/chapters'
import { clock } from '../shared/edit/timeAxis'
import type { Chapter } from '../shared/recording/types'
import type { EditorSession } from './editorSession'
import { api, failed, toast } from './store'
import { Group, Icon, IconButton } from './ui'

export const copyChapters = (lines: string): void =>
  void api.copyText(lines).then(() => toast('info', 'Copied. Paste it into the description of your video.'), failed('Could not copy the chapters.'))

function ChapterRow({ session, chapter: c, time, active }: { session: EditorSession; chapter: Chapter; time: number; active: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const isNew = session.newChapter.value === c.at
  useEffect(() => {
    if (!isNew) return
    session.newChapter.value = null
    field.current?.focus()
    field.current?.select()
  }, [isNew])
  const save = (): void => {
    const title = draft?.trim()
    setDraft(null)
    if (title && title !== c.title) session.changeChapter(c, { title })
  }
  return (
    <div class="caption-row chapter" data-active={active}>
      <button type="button" class="tabular" title="Go there" onClick={() => session.player.value?.seekMoment(c.at)}>{clock(time)}</button>
      <input
        ref={field} value={draft ?? c.title} aria-label={`Chapter at ${clock(time)}`} maxLength={100}
        onInput={(e) => setDraft(e.currentTarget.value)} onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { setDraft(null); e.stopPropagation() }
        }}
      />
      <IconButton icon="x" label="Remove this chapter" onClick={() => session.deleteChapter(c)} />
    </div>
  )
}

export function Chapters({ session }: { session: EditorSession }) {
  const chapters = session.project.value.chapters ?? []
  const timeline = session.timeline.value
  const length = timeline?.durationNew ?? session.duration
  const finished = finishedChapters(chapters, timeline, session.duration)
  const problem = chapterProblem(finished, length)
  const { moment } = session.time.value
  const active = chapters.filter((c) => c.at <= moment + 0.05).length - 1
  return (
    <>
      <Group>
        <p class="fine">They are saved in the video, and you can paste them into its description, where YouTube makes chapters of them.</p>
        {chapters.length > 0 && (
          <div class="caption-list">
            {chapters.map((c, i) => <ChapterRow key={c.at} session={session} chapter={c} time={timeline?.toNew(c.at) ?? c.at} active={i === active} />)}
          </div>
        )}
        <button type="button" class="button wide" title="C" onClick={() => session.addChapter()}><Icon name="plus" />Begin a chapter here</button>
      </Group>
      {finished.length > 0 && (
        <Group title="For the description">
          <pre class="chapter-lines">{chapterLines(finished)}</pre>
          {problem && <p class="fine">{problem}.</p>}
          <button type="button" class="button wide" onClick={() => copyChapters(chapterLines(finished))}><Icon name="copy" />Copy</button>
        </Group>
      )}
    </>
  )
}
