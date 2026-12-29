import type { RefObject } from 'preact'
import { useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import type { HiddenArea, MarkKind, Rect } from '../shared/recording/types'
import type { EditorSession } from './editorSession'
import { useCanvasBox } from './onTop'
import { drag, Group, Icon } from './ui'

/** Places of the screen that nobody may read: the panel, and drawing and moving them in the preview. */

/** pixels of the recorded screen */
const SMALLEST = 8

export function Hide({ session }: { session: EditorSession }) {
  const chosen = session.selectedHidden.value
  const all = session.project.value.hidden ?? []
  const { moment } = session.time.value
  const during = (h: HiddenArea): string => (h.start <= 0.01 && h.end >= session.duration - 0.01 ? 'In the whole video' : `${clock(h.start, 1)} to ${clock(h.end, 1)}`)
  if (chosen) {
    return (
      <>
        <Group title={during(chosen)}>
          <div class="row">
            <button type="button" class="button" disabled={moment >= chosen.end - 0.1} onClick={() => session.changeHidden(chosen, { start: moment })}>Starts here</button>
            <button type="button" class="button" disabled={moment <= chosen.start + 0.1} onClick={() => session.changeHidden(chosen, { end: moment })}>Ends here</button>
          </div>
          {during(chosen) !== 'In the whole video' && (
            <button type="button" class="button wide" onClick={() => session.changeHidden(chosen, { start: 0, end: session.duration })}>In the whole video</button>
          )}
          <p class="fine">Drag it in the video to move it, and a corner to change its size. It stays in this place: when the page scrolls or the window moves, hide the new place too.</p>
        </Group>
        <div class="row">
          <button type="button" class="button" onClick={() => session.deleteHidden(chosen)}><Icon name="trash" />Show again</button>
          <button type="button" class="button quiet" onClick={() => (session.selection.value = null)}>Done</button>
        </div>
      </>
    )
  }
  return (
    <Group>
      <p>Makes an address, a key or a name unreadable, also when the video zooms in.</p>
      {session.drawing.value === 'hide'
        ? <button type="button" class="button wide" onClick={() => (session.toDraw.value = null)}><Icon name="x" />Now draw a box in the video</button>
        : <button type="button" class="button primary wide" onClick={() => session.beginHiding()}><Icon name="hide" />Hide a place</button>}
      <p class="fine">It is hidden in the whole video, or only in the part you marked in the timeline before. What you say is not hidden: cut that out.</p>
      {all.length > 0 && (
        <div class="top-list">
          {all.map((h) => (
            <button type="button" key={h.id} onClick={() => session.selectHidden(h.id)}>
              <Icon name="hide" size={20} />
              <span>{Math.round(h.w)} × {Math.round(h.h)}<small class="tabular">{during(h)}</small></span>
            </button>
          ))}
        </div>
      )}
      {all.length > 0 && <p class="fine">Your recording on this computer still has everything. Only share the exported video, not the recording's folder.</p>}
    </Group>
  )
}

const DRAW: Record<'hide' | MarkKind, string> = {
  hide: 'Draw a box over what nobody may read', box: 'Draw a box around what matters', arrow: 'Draw a box around what the arrow points at', spotlight: 'Draw a box around what stays bright'
}

/** Over the preview: the place of the screen that is being drawn, and the frame of the chosen one, which is hidden or pointed at. */
export function PlaceFrame({ session, canvas }: { session: EditorSession; canvas: RefObject<HTMLCanvasElement | null> }) {
  const at = useCanvasBox(canvas)
  const [drawn, setDrawn] = useState<Rect | null>(null)
  const { moment } = session.time.value
  void session.project.value // a zoom may have moved the picture
  const hidden = session.selectedHidden.value
  const mark = session.selectedMark.value
  const h = hidden ?? mark
  const change = (to: Partial<Rect>, key: string): void => (hidden ? session.changeHidden(hidden, to, key) : session.changeMark(mark!, to, key))
  const drawing = session.drawing.value
  if (at.width === 0 || (!drawing && !h)) return null
  const place = session.player.value?.screenPlace() ?? null
  const { screen } = session.meta.manifest
  const stage = { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: `${at.height}px` }
  if (!place) {
    return drawing ? <div class="top-stage" style={stage}><p class="hide-note">The screen is not in the picture here. Go to a moment where it is.</p></div> : null
  }
  /** pixels of the preview for one of the recorded screen */
  const fx = (place.at.w * at.width) / place.view.w
  const fy = (place.at.h * at.height) / place.view.h
  const left = place.at.x * at.width
  const top = place.at.y * at.height
  const css = (r: Rect) => ({ left: `${left + (r.x - place.view.x) * fx}px`, top: `${top + (r.y - place.view.y) * fy}px`, width: `${r.w * fx}px`, height: `${r.h * fy}px` })
  const within = (v: number, most: number): number => Math.min(most, Math.max(0, v))
  const between = (x0: number, y0: number, x1: number, y1: number): Rect => {
    const [ax, bx] = [within(Math.min(x0, x1), screen.width), within(Math.max(x0, x1), screen.width)]
    const [ay, by] = [within(Math.min(y0, y1), screen.height), within(Math.max(y0, y1), screen.height)]
    return { x: ax, y: ay, w: bx - ax, h: by - ay }
  }

  if (drawing) {
    const begin = (e: PointerEvent): void => {
      if (e.button !== 0) return
      e.preventDefault()
      const box = canvas.current!.getBoundingClientRect()
      const x0 = (e.clientX - box.left - left) / fx + place.view.x
      const y0 = (e.clientY - box.top - top) / fy + place.view.y
      let now: Rect | null = null
      drag(e, (dx, dy) => setDrawn(now = between(x0, y0, x0 + dx / fx, y0 + dy / fy)), () => {
        setDrawn(null)
        // too small to have been meant: drawing goes on
        if (!now || now.w < SMALLEST || now.h < SMALLEST) return
        if (drawing === 'hide') session.addHidden(now)
        else session.addMark(drawing, now)
      })
    }
    return (
      <div class="top-stage drawing" style={stage} onPointerDown={begin}>
        {drawn ? <div class="hide-drawn" data-solid={drawing === 'hide'} style={css(drawn)} /> : <p class="hide-note">{DRAW[drawing]}</p>}
      </div>
    )
  }
  if (!h || moment < h.start || moment > h.end) return null
  const move = (e: PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const key = `hide-move-${Date.now()}`
    drag(e, (dx, dy) => change({ x: within(h.x + dx / fx, screen.width - h.w), y: within(h.y + dy / fy, screen.height - h.h) }, key))
  }
  /** the opposite corner stays where it is */
  const size = (e: PointerEvent, corner: string): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const key = `hide-size-${Date.now()}`
    const [fixedX, fixedY] = [corner.endsWith('l') ? h.x + h.w : h.x, corner.startsWith('t') ? h.y + h.h : h.y]
    const [x, y] = [corner.endsWith('l') ? h.x : h.x + h.w, corner.startsWith('t') ? h.y : h.y + h.h]
    drag(e, (dx, dy) => {
      const r = between(fixedX, fixedY, x + dx / fx, y + dy / fy)
      if (r.w >= SMALLEST && r.h >= SMALLEST) change(r, key)
    })
  }
  const nudge = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    const step = e.shiftKey ? 20 : 4
    change({ x: within(h.x + by[0]! * step, screen.width - h.w), y: within(h.y + by[1]! * step, screen.height - h.h) }, 'hide-nudge')
  }
  return (
    <div class="top-stage" style={stage}>
      <div class="top-frame" tabIndex={0} role="application" aria-label={`${hidden ? 'Hidden place' : 'Marked place'}. Move it with the arrow keys.`} onPointerDown={move} onKeyDown={nudge} style={css(h)}>
        {(['tl', 'tr', 'bl', 'br'] as const).map((c) => <i key={c} class={c} onPointerDown={(e) => size(e, c)} />)}
      </div>
    </div>
  )
}
