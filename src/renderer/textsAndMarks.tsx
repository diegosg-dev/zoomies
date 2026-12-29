import type { RefObject } from 'preact'
import { useEffect, useMemo, useRef } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import { DEFAULT_MARK_COLOR, MARK_KINDS, MOST_TEXT_ON_TOP, type Mark, type MarkKind, type TextLook, type TextOnTop, type TimeRange } from '../shared/recording/types'
import { captionFont } from '../shared/render/scene'
import { cornerOf, layoutText } from '../shared/render/texts'
import type { EditorSession } from './editorSession'
import { useCanvasBox } from './onTop'
import { drag, Group, Icon, Segmented, Slider, type IconName } from './ui'

/** Words on the video, and what points at a place of the screen: the panel, and the frame to move a text in the preview. */

export const MARK_NAMES: Record<MarkKind, [name: string, icon: IconName]> = { box: ['Frame', 'zoom'], arrow: ['Arrow', 'arrow'], spotlight: ['Spotlight', 'spotlight'] }
const LOOKS: ReadonlyArray<{ value: TextLook; label: string; title: string }> = [
  { value: 'label', label: 'Label', title: 'On a dark label' },
  { value: 'plain', label: 'Plain', title: 'Only the letters' },
  { value: 'card', label: 'Full page', title: 'On your background, instead of the video: for a title between two parts' }
]
const COLORS = [DEFAULT_MARK_COLOR, '#ffd43b', '#51cf66', '#4dabf7', '#ffffff']

const during = (r: TimeRange): string => `${clock(r.start, 1)} to ${clock(r.end, 1)}`

/** From when to when, set at the playhead. */
function Times({ session, of, change }: { session: EditorSession; of: TimeRange; change(to: Partial<TimeRange>): void }) {
  const { moment } = session.time.value
  return (
    <div class="row">
      <button type="button" class="button" disabled={moment >= of.end - 0.3} onClick={() => change({ start: moment })}>Starts here</button>
      <button type="button" class="button" disabled={moment <= of.start + 0.3} onClick={() => change({ end: moment })}>Ends here</button>
    </div>
  )
}

function OneText({ session, text: t }: { session: EditorSession; text: TextOnTop }) {
  const field = useRef<HTMLTextAreaElement>(null)
  // a new one is there to be written
  useEffect(() => {
    if (t.text === 'Your text') field.current?.select()
  }, [t.id])
  return (
    <>
      <Group title={`Text, ${during(t)}`}>
        <textarea
          ref={field} rows={3} maxLength={MOST_TEXT_ON_TOP} aria-label="Text on the video" defaultValue={t.text} key={t.id}
          // without any letter it would be gone while it is being written
          onInput={(e) => e.currentTarget.value.trim() && session.changeText(t, { text: e.currentTarget.value }, 'text')}
          onBlur={(e) => { if (!e.currentTarget.value.trim()) e.currentTarget.value = t.text }}
        />
        <Segmented label="Look of the text" value={t.look} options={LOOKS} onChange={(look) => session.changeText(t, { look })} />
        <Slider label="Size" value={t.size ?? 1} min={0.5} max={2.5} step={0.05} normal={1} onChange={(size) => session.changeText(t, { size }, 'text-size')} />
        <Times session={session} of={t} change={(to) => session.changeText(t, to)} />
        {t.look !== 'card' && <p class="fine">Drag it in the video to move it.</p>}
      </Group>
      <div class="row">
        <button type="button" class="button" onClick={() => session.deleteText(t)}><Icon name="trash" />Remove</button>
        <button type="button" class="button quiet" onClick={() => (session.selection.value = null)}>Done</button>
      </div>
    </>
  )
}

function OneMark({ session, mark: m }: { session: EditorSession; mark: Mark }) {
  const color = m.color ?? DEFAULT_MARK_COLOR
  return (
    <>
      <Group title={`${MARK_NAMES[m.kind][0]}, ${during(m)}`}>
        <Segmented label="Kind of mark" value={m.kind} options={MARK_KINDS.map((k) => ({ value: k, label: MARK_NAMES[k][0] }))} onChange={(kind) => session.changeMark(m, { kind })} />
        {m.kind !== 'spotlight' && (
          <div class="swatches" role="radiogroup" aria-label="Color">
            {COLORS.map((c) => <button type="button" key={c} role="radio" aria-checked={c === color} aria-label={c} style={{ background: c }} onClick={() => session.changeMark(m, { color: c })} />)}
            <label class="own-color" title="Your own color">
              <span class="sr-only">Your own color</span>
              <input type="color" value={color} onInput={(e) => session.changeMark(m, { color: e.currentTarget.value }, 'mark-color')} />
            </label>
          </div>
        )}
        <Times session={session} of={m} change={(to) => session.changeMark(m, to)} />
        <p class="fine">Drag it in the video to move it, and a corner to change its size. It stays at this place of the screen, also when the video zooms in.</p>
      </Group>
      <div class="row">
        <button type="button" class="button" onClick={() => session.deleteMark(m)}><Icon name="trash" />Remove</button>
        <button type="button" class="button quiet" onClick={() => (session.selection.value = null)}>Done</button>
      </div>
    </>
  )
}

export function TextsAndMarks({ session }: { session: EditorSession }) {
  const text = session.selectedText.value
  const mark = session.selectedMark.value
  if (text) return <OneText session={session} text={text} />
  if (mark) return <OneMark session={session} mark={mark} />
  const { texts = [], marks = [] } = session.project.value
  const { value: drawing } = session.drawing
  const all = [...texts.map((t) => ({ ...t, icon: 'text' as IconName, name: t.text, open: () => session.selectText(t.id) })), ...marks.map((m) => ({ ...m, icon: MARK_NAMES[m.kind][1], name: MARK_NAMES[m.kind][0], open: () => session.selectMark(m.id) }))]
    .sort((a, b) => a.start - b.start)
  return (
    <>
      <Group title="Write on the video">
        <button type="button" class="button wide" title="T" onClick={() => session.addText()}><Icon name="plus" />Add a text here</button>
      </Group>
      <Group title="Point at something">
        <div class="mark-kinds">
          {MARK_KINDS.map((k) => (
            <button type="button" key={k} aria-pressed={drawing === k} onClick={() => (drawing === k ? (session.toDraw.value = null) : session.beginMark(k))}>
              <Icon name={MARK_NAMES[k][1]} size={20} />{MARK_NAMES[k][0]}
            </button>
          ))}
        </div>
        <p class="fine">{drawing ? 'Now draw a box in the video.' : 'Then draw a box in the video. It lasts a few seconds, or as long as the part you marked in the timeline before.'}</p>
      </Group>
      {all.length > 0 && (
        <Group title="In this video">
          <div class="top-list">
            {all.map((x) => (
              <button type="button" key={x.id} onClick={x.open}>
                <Icon name={x.icon} size={20} />
                <span class="line-clamp">{x.name}<small class="tabular">{during(x)}</small></span>
              </button>
            ))}
          </div>
        </Group>
      )}
    </>
  )
}

/** The frame around the chosen text, exactly over the preview. */
export function TextFrame({ session, canvas }: { session: EditorSession; canvas: RefObject<HTMLCanvasElement | null> }) {
  const at = useCanvasBox(canvas)
  const measuring = useMemo(() => document.createElement('canvas').getContext('2d')!, [])
  const t = session.selectedText.value
  const { moment } = session.time.value
  // a card has its place already
  if (!t || t.look === 'card' || at.width === 0 || moment < t.start || moment >= t.end) return null
  const out = { width: at.width, height: at.height }
  const { w, h } = layoutText(t, out, (text, size) => {
    measuring.font = captionFont(size)
    return measuring.measureText(text).width
  })
  const corner = cornerOf(t, w, h, out)
  /** where its middle really is; what is asked for may be too close to the edge */
  const x = (corner.x + w / 2) / out.width
  const y = (corner.y + h / 2) / out.height
  const place = (toX: number, toY: number, key: string): void => {
    const c = cornerOf({ x: Math.abs(toX - 0.5) < 0.015 ? 0.5 : toX, y: toY }, w, h, out)
    session.changeText(t, { x: (c.x + w / 2) / out.width, y: (c.y + h / 2) / out.height }, key)
  }
  const move = (e: PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const key = `text-move-${Date.now()}`
    drag(e, (dx, dy) => place(x + dx / out.width, y + dy / out.height, key))
  }
  const nudge = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    // more than what the middle catches
    place(x + by[0]! * 0.02, y + by[1]! * 0.02, 'text-nudge')
  }
  return (
    <div class="top-stage" style={{ left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` }}>
      <div
        class="top-frame" tabIndex={0} role="application" aria-label="Text. Move it with the arrow keys." onPointerDown={move} onKeyDown={nudge}
        style={{ left: `${corner.x}px`, top: `${corner.y}px`, width: `${w}px`, height: `${h}px` }}
      />
    </div>
  )
}
