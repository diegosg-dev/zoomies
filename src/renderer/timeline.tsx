import { useSignal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { moveRange, resizeRange, scrollForScale, snap } from '../shared/edit/drag'
import { clock, tickStep } from '../shared/edit/timeAxis'
import { mistakeIsCut } from '../shared/recorder/mistakes'
import { MIN_SPEED_SEC, setSpeed } from '../shared/edit/speeds'
import { MIN_VIEW_SEC, setView } from '../shared/edit/views'
import { freeSpan, MIN_ZOOM_SEC, type ZoomBlock } from '../shared/planner/projectEdits'
import type { ViewStretch } from '../shared/planner/viewPlanner'
import type { HiddenArea, SceneView, SpeedRange, TimeRange } from '../shared/recording/types'
import type { EditorSession, Panel } from './editorSession'
import { MARK_NAMES } from './textsAndMarks'
import { drag, Icon, IconButton, type IconName } from './ui'

/**
 * The time line shows the whole recording, in recorded time. What is left out
 * of the video stays visible as a dimmed stretch, so nothing is ever lost from
 * sight and every cut can be taken back where it was made.
 */

/** room at both ends, so the trim handles can be grabbed */
const EDGE = 20
const MAX_PX_PER_SEC = 400
const SNAP_PX = 7
const MIN_MARK_SEC = 0.1
const MOST_HIDDEN_ROWS = 3

interface Scale {
  px: number
  /** seconds to pixels from the left end */
  x(t: number): number
}

const box = (s: Scale, r: TimeRange) => ({ left: `${s.x(r.start)}px`, width: `${Math.max(2, (r.end - r.start) * s.px)}px` })

function Ruler({ scale, duration, from, to }: { scale: Scale; duration: number; from: number; to: number }) {
  const step = tickStep(scale.px)
  const marks: number[] = []
  for (let i = Math.max(0, Math.floor(from / step)); i * step <= Math.min(duration, to); i++) marks.push(i * step)
  return (
    <div class="tl-ruler" aria-hidden="true" style={{ '--minor': `${(step * scale.px) / 5}px`, '--edge': `${EDGE}px` }}>
      {marks.map((t) => <span key={t} class="tabular" style={{ left: `${scale.x(t)}px` }}>{clock(t, step < 1 ? 1 : 0)}</span>)}
    </div>
  )
}

/** Only what is on screen is drawn, so the length of the recording does not matter. */
function Waveform({ session, scale, scrollLeft, width }: { session: EditorSession; scale: Scale; scrollLeft: number; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { mic, system, perSec } = session.peaks.value
  useLayoutEffect(() => {
    const c = canvas.current!
    const ratio = window.devicePixelRatio
    const h = c.clientHeight
    c.width = Math.max(1, Math.round(width * ratio))
    c.height = Math.max(1, Math.round(h * ratio))
    const ctx = c.getContext('2d')!
    ctx.scale(ratio, ratio)
    const css = getComputedStyle(c)
    const draw = (values: Float32Array | undefined, color: string, size: number): void => {
      if (!values) return
      ctx.fillStyle = color
      ctx.beginPath()
      const maxH = h - 14
      const invPx = 1 / scale.px
      const stepSec = 3 * invPx
      for (let x = 0; x < width; x += 3) {
        const t0 = (x + scrollLeft - EDGE) * invPx
        const a = Math.floor(t0 * perSec)
        const b = Math.max(a + 1, Math.floor((t0 + stepSec) * perSec))
        if (b <= 0 || a >= values.length) continue
        let top = 0
        const from = a < 0 ? 0 : a
        const to = b > values.length ? values.length : b
        for (let i = from; i < to; i++) {
          const v = values[i]!
          if (v > top) top = v
        }
        const bar = Math.max(2, top * maxH * size)
        ctx.rect(x, (h - bar) / 2, 2, bar)
      }
      ctx.fill()
    }
    draw(system, css.getPropertyValue('--wave-system'), mic ? 0.8 : 1)
    draw(mic, css.getPropertyValue('--wave-mic'), 1)
  }, [mic, system, perSec, scale.px, scrollLeft, width])
  return <canvas ref={canvas} class="tl-wave" style={{ width: `${width}px`, left: `${scrollLeft}px` }} aria-hidden="true" />
}

function ZoomPill({ session, block, scale }: { session: EditorSession; block: ZoomBlock; scale: Scale }) {
  const chosen = session.selectedZoom.value?.id === block.id
  const begin = (e: PointerEvent, part: 'move' | 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const was: TimeRange = { start: block.startSec, end: block.endSec }
    const free = freeSpan(session.current.value, (was.start + was.end) / 2, block.id) ?? was
    const marks = [session.time.value.moment]
    // the whole drag is one step to undo, however long it takes
    const key = `drag-${Date.now()}`
    drag(e, (dx) => {
      let by = dx / scale.px
      const edge = part === 'end' ? was.end : was.start
      by = snap(edge + by, marks, SNAP_PX / scale.px) - edge
      const next = part === 'move' ? moveRange(was, by, free) : resizeRange(was, part, by, free, MIN_ZOOM_SEC)
      session.changeZoom(block, { startSec: next.start, endSec: next.end, moved: true }, key)
    }, (moved) => {
      if (!moved) session.selectZoom(block.id)
      else session.selection.value = { kind: 'zoom', id: block.id }
    })
  }
  const wide = (block.endSec - block.startSec) * scale.px
  return (
    <button
      type="button" class="zoom-pill" aria-pressed={chosen} style={box(scale, { start: block.startSec, end: block.endSec })}
      aria-label={`Zoom ${block.scale.toFixed(1)} times at ${clock(block.startSec)}`} title="Drag to move, pull an end to change its length"
      onPointerDown={(e) => begin(e, 'move')}
      onClick={(e) => e.detail === 0 && session.selectZoom(block.id)}
    >
      <i class="grip start" onPointerDown={(e) => begin(e, 'start')} />
      {wide > 34 && <Icon name={block.glass ? 'glass' : 'zoom'} size={14} />}
      {wide > 70 && <span class="tabular">{block.scale.toFixed(1)}×</span>}
      <i class="grip end" onPointerDown={(e) => begin(e, 'end')} />
    </button>
  )
}

/** An empty place in the zoom lane shows what a click would add. */
function ZoomLane({ session, scale, timeAt }: { session: EditorSession; scale: Scale; timeAt(e: PointerEvent | MouseEvent): number }) {
  const [ghost, setGhost] = useState<TimeRange | null>(null)
  const blocks = session.zooms.value.filter((z) => !z.disabled)
  return (
    <div
      class="tl-lane zooms" aria-label="Zooms"
      onPointerMove={(e) => setGhost(e.target === e.currentTarget && e.buttons === 0 ? session.newZoomAt(timeAt(e)) : null)}
      onPointerLeave={() => setGhost(null)}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        setGhost(null)
        session.addZoom(timeAt(e))
      }}
    >
      {ghost && <span class="zoom-ghost" style={box(scale, ghost)}><Icon name="plus" size={14} /></span>}
      {blocks.length === 0 && !ghost && <p class="tl-empty">No zooms. Click here to add one.</p>}
      {blocks.map((b) => <ZoomPill key={b.id} session={session} block={b} scale={scale} />)}
    </div>
  )
}

export const VIEW_NAMES: Record<SceneView, string> = { face: 'Face', side: 'Both', screen: 'Screen' }

function ViewPill({ session, view: v, scale }: { session: EditorSession; view: ViewStretch; scale: Scale }) {
  const chosen = session.selectedView.value?.start === v.start
  const middle = (v.start + v.end) / 2
  const pull = (e: PointerEvent, edge: 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    // from the project as it was, so that a neighbour comes back when the drag does
    const before = session.project.value
    const key = `view-${Date.now()}`
    drag(e, (dx) => {
      const t = snap(v[edge] + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px)
      const next = resizeRange(v, edge, t - v[edge], { start: 0, end: session.duration }, MIN_VIEW_SEC)
      session.edit(() => setView(setView(before, v, null), next, v.view), key)
      session.selection.value = { kind: 'view', at: (next.start + next.end) / 2 }
    }, (moved) => !moved && session.selectView(middle))
  }
  const wide = (v.end - v.start) * scale.px
  return (
    <button
      type="button" class="view-pill" data-view={v.view} data-own={v.own} aria-pressed={chosen} style={box(scale, v)}
      aria-label={`${VIEW_NAMES[v.view]} at ${clock(v.start)}${v.own ? '' : ', automatic'}`}
      title={v.own ? 'Chosen by you. Pull an end to change its length, press Delete to leave it to Zoomies.' : 'Click to change it. Keys 1, 2 and 3 change the view from the playhead on.'}
      onClick={() => session.selectView(middle)}
    >
      {v.own && <i class="grip start" onPointerDown={(e) => pull(e, 'start')} onClick={(e) => e.stopPropagation()} />}
      {wide > 26 && <Icon name={v.view} size={14} />}
      {wide > 74 && <span>{VIEW_NAMES[v.view]}</span>}
      {v.own && <i class="grip end" onPointerDown={(e) => pull(e, 'end')} onClick={(e) => e.stopPropagation()} />}
    </button>
  )
}

const MIN_TOP_SEC = 0.5

/** something on top of the video, whatever kind it is */
interface Lying extends TimeRange {
  id: string
  name: string
  icon: IconName
  kind: 'overlay' | 'text' | 'mark'
  change(to: TimeRange, key: string): void
  select(): void
}

const lyingOn = (session: EditorSession): Lying[] => {
  const { overlays = [], texts = [], marks = [] } = session.project.value
  return [
    ...overlays.map((o): Lying => ({
      id: o.id, start: o.start, end: o.end, kind: 'overlay', name: o.kind === 'image' ? 'Picture' : 'Video', icon: o.kind === 'image' ? 'look' : 'camera',
      change: (to, key) => session.changeOverlay(o, to, key), select: () => session.selectOverlay(o.id)
    })),
    ...texts.map((t): Lying => ({ id: t.id, start: t.start, end: t.end, kind: 'text', name: t.text, icon: 'text', change: (to, key) => session.changeText(t, to, key), select: () => session.selectText(t.id) })),
    ...marks.map((m): Lying => ({ id: m.id, start: m.start, end: m.end, kind: 'mark', name: MARK_NAMES[m.kind][0], icon: MARK_NAMES[m.kind][1], change: (to, key) => session.changeMark(m, to, key), select: () => session.selectMark(m.id) }))
  ]
}

function TopPill({ session, lying: o, scale, row, rows }: { session: EditorSession; lying: Lying; scale: Scale; row: number; rows: number }) {
  const begin = (e: PointerEvent, part: 'move' | 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const key = `top-${Date.now()}`
    const whole = { start: 0, end: session.duration }
    drag(e, (dx) => {
      const edge = part === 'end' ? o.end : o.start
      const by = snap(edge + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px) - edge
      const { start, end } = part === 'move' ? moveRange(o, by, whole) : resizeRange(o, part, by, whole, MIN_TOP_SEC)
      o.change({ start, end }, key)
    }, (moved) => {
      if (!moved) o.select()
      else session.selection.value = { kind: o.kind, id: o.id }
    })
  }
  const { name } = o
  const chosen = session.selection.value
  const wide = (o.end - o.start) * scale.px
  return (
    <button
      type="button" class="view-pill top-pill" aria-pressed={chosen?.kind === o.kind && chosen.id === o.id}
      style={{ ...box(scale, o), top: `${(row / rows) * 100}%`, bottom: `${(1 - (row + 1) / rows) * 100}%` }}
      aria-label={`${name} on top at ${clock(o.start)}`} title="Drag to move, pull an end to change its length"
      onPointerDown={(e) => begin(e, 'move')} onClick={(e) => e.detail === 0 && o.select()}
    >
      <i class="grip start" onPointerDown={(e) => begin(e, 'start')} />
      {wide > 26 && rows < 3 && <Icon name={o.icon} size={rows > 1 ? 11 : 14} />}
      {wide > 74 && rows === 1 && <span>{name}</span>}
      <i class="grip end" onPointerDown={(e) => begin(e, 'end')} />
    </button>
  )
}

/** Pictures, videos, texts and marks on top; those at the same time share the height. */
function TopLane({ session, scale }: { session: EditorSession; scale: Scale }) {
  const all = lyingOn(session)
  const ends: number[] = []
  const rows = new Map([...all].sort((a, b) => a.start - b.start).map((o) => {
    const free = ends.findIndex((e) => e <= o.start + 0.01)
    const row = free < 0 ? ends.length : free
    ends[row] = o.end
    return [o, row]
  }))
  return (
    <div class="tl-lane tops" aria-label="On top">
      {all.map((o) => <TopPill key={`${o.kind}-${o.id}`} session={session} lying={o} scale={scale} row={rows.get(o)!} rows={ends.length} />)}
    </div>
  )
}

/** Little flags in the ruler. */
const ChapterFlags = ({ session, scale }: { session: EditorSession; scale: Scale }) => (
  <>
    {(session.project.value.chapters ?? []).map((c, i) => {
      const begin = (e: PointerEvent): void => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.preventDefault()
        const before = session.project.value
        const key = `chapter-${Date.now()}`
        drag(e, (dx) => {
          const at = Math.max(0, Math.min(session.duration, snap(c.at + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px)))
          session.edit(() => ({ ...before, chapters: before.chapters!.map((x, k) => (k === i ? { ...x, at } : x)) }), key)
        }, (moved) => {
          if (moved) return
          session.panel.value = 'chapters'
          session.player.value?.seekMoment(c.at)
        })
      }
      return <button type="button" key={i} class="tl-flag" style={{ left: `${scale.x(c.at)}px` }} title={c.title} aria-label={`Chapter ${c.title} at ${clock(c.at)}`} onPointerDown={begin} onClick={(e) => e.detail === 0 && session.player.value?.seekMoment(c.at)} />
    })}
  </>
)

/** What the user wants changed, each at its place. */
const CommentPins = ({ session, scale }: { session: EditorSession; scale: Scale }) => (
  <>
    {(session.project.value.comments ?? []).map((c) => (
      <button
        type="button" key={c.id} class="tl-comment" data-done={!!c.answer} style={{ left: `${scale.x(c.start)}px`, '--long': `${c.end ? scale.x(c.end) - scale.x(c.start) : 0}px` }}
        title={c.answer ? `${c.text}\n${c.answer}` : c.text} aria-label={`Comment at ${clock(c.start)}: ${c.text}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          session.panel.value = 'ask'
          session.player.value?.seekMoment(c.start)
        }}
      ><Icon name={c.answer ? 'check' : 'comment'} size={11} /></button>
    ))}
  </>
)

/** Where the mistake key was pressed while recording. */
const Mistakes = ({ session, scale }: { session: EditorSession; scale: Scale }) => (
  <>
    {(session.project.value.mistakes ?? []).map((t) => {
      const cut = mistakeIsCut(t, session.project.value)
      const what = cut
        ? 'You pressed the mistake key here. What you said before it is cut out; double-click the cut to bring it back.'
        : 'You pressed the mistake key here, but what you said before it is still in the video. Cut it yourself, or use Edit with AI.'
      return (
        <button
          type="button" key={t} class="tl-mistake" data-open={!cut} style={{ left: `${scale.x(t)}px` }} aria-label={`Mistake key at ${clock(t)}, ${cut ? 'cut out' : 'not cut yet'}`}
          title={what} onPointerDown={(e) => e.stopPropagation()} onClick={() => session.player.value?.seekMoment(t)}
        ><Icon name="undo" size={11} /></button>
      )
    })}
  </>
)

/** Who fills the picture: the face, the screen, or both. Only with a camera. */
const ViewLane = ({ session, scale }: { session: EditorSession; scale: Scale }) => (
  <div class="tl-lane views" aria-label="Face and screen">
    {session.views.value!.map((v, n) => <ViewPill key={n} session={session} view={v} scale={scale} />)}
  </div>
)

function Cuts({ session, scale }: { session: EditorSession; scale: Scale }) {
  const trim = session.trim.value
  const chosen = session.selection.value
  return (
    <>
      {session.cuts.value.map((c) => {
        // the trimmed ends have their own handles
        if (c.end <= trim.start + 0.05 || c.start >= trim.end - 0.05) return null
        const on = chosen?.kind === 'cut' && Math.abs(chosen.range.start - c.start) < 0.01
        return (
          <button
            type="button" key={c.start} class="tl-cut" aria-pressed={on} style={box(scale, c)}
            aria-label={`Left out: ${clock(c.end - c.start, 1)} at ${clock(c.start)}`} title={`${clock(c.end - c.start, 1)} left out. Click to choose, double-click to bring back.`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => (session.selection.value = { kind: 'cut', range: { start: c.start, end: c.end } })}
            onDblClick={() => session.bringBack(c)}
          />
        )
      })}
    </>
  )
}

/** What goes by faster, over its sound, which is not in the video. */
function Speeds({ session, scale }: { session: EditorSession; scale: Scale }) {
  const pull = (e: PointerEvent, s: SpeedRange, edge: 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    // from the project as it was, so that a neighbour comes back when the drag does
    const before = session.project.value
    const key = `speed-${Date.now()}`
    drag(e, (dx) => {
      const t = snap(s[edge] + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px)
      const next = resizeRange(s, edge, t - s[edge], { start: 0, end: session.duration }, MIN_SPEED_SEC)
      session.edit(() => setSpeed(setSpeed(before, s, null), next, s.rate), key)
      session.selection.value = { kind: 'speed', at: (next.start + next.end) / 2 }
    }, (moved) => !moved && session.selectSpeed((s.start + s.end) / 2))
  }
  return (
    <>
      {(session.project.value.speeds ?? []).map((s) => {
        const wide = (s.end - s.start) * scale.px
        return (
          <button
            type="button" key={s.start} class="tl-speed" aria-pressed={session.selectedSpeed.value === s} style={box(scale, s)}
            aria-label={`${s.rate} times faster at ${clock(s.start)}`} title={`${clock(s.end - s.start, 1)} go by ${s.rate} times faster, without sound. Pull an end to change its length, press Delete for normal speed.`}
            onPointerDown={(e) => e.stopPropagation()} onClick={() => session.selectSpeed((s.start + s.end) / 2)}
          >
            <i class="grip start" onPointerDown={(e) => pull(e, s, 'start')} onClick={(e) => e.stopPropagation()} />
            {wide > 44 && <Icon name="faster" size={13} />}
            {wide > 24 && <span class="tabular">{s.rate}×</span>}
            <i class="grip end" onPointerDown={(e) => pull(e, s, 'end')} onClick={(e) => e.stopPropagation()} />
          </button>
        )
      })}
    </>
  )
}

/** When something is hidden: a thin line at the bottom of the sound for each, the chosen one with ends to pull. */
function HiddenBars({ session, scale }: { session: EditorSession; scale: Scale }) {
  const begin = (e: PointerEvent, h: HiddenArea, part: 'move' | 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    const key = `hidden-${Date.now()}`
    const whole = { start: 0, end: session.duration }
    drag(e, (dx) => {
      const edge = part === 'end' ? h.end : h.start
      const by = snap(edge + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px) - edge
      const { start, end } = part === 'move' ? moveRange(h, by, whole) : resizeRange(h, part, by, whole, MIN_MARK_SEC)
      session.changeHidden(h, { start, end }, key)
    }, (moved) => {
      if (!moved) session.selectHidden(h.id)
    })
  }
  const all = session.project.value.hidden ?? []
  const rows = Math.min(all.length, MOST_HIDDEN_ROWS)
  return (
    <>
      {all.map((h, i) => (
        <button
          type="button" key={h.id} class="tl-hidden" aria-pressed={session.selectedHidden.value?.id === h.id} style={{ ...box(scale, h), bottom: `${(rows - 1 - (i % rows)) * 14 + 2}px` }}
          aria-label={`Hidden place, ${clock(h.start)} to ${clock(h.end)}`} title="A hidden place of the screen. Pull an end to change how long it is hidden."
          onPointerDown={(e) => begin(e, h, 'move')} onClick={(e) => e.detail === 0 && session.selectHidden(h.id)}
        >
          <i class="grip start" onPointerDown={(e) => begin(e, h, 'start')} />
          {(h.end - h.start) * scale.px > 34 && <Icon name="hide" size={10} />}
          <i class="grip end" onPointerDown={(e) => begin(e, h, 'end')} />
        </button>
      ))}
    </>
  )
}

/** Where the sound is louder or quieter than in the rest. */
const Volumes = ({ session, scale }: { session: EditorSession; scale: Scale }) => (
  <>
    {(session.project.value.volumes ?? []).map((v) => {
      const wide = (v.end - v.start) * scale.px
      const { micAudio, systemAudio } = session.load.media
      const heard = [micAudio && (v.mic ?? 1), systemAudio && (v.system ?? 1)].filter((x) => typeof x === 'number')
      const said = heard.every((x) => x === heard[0]) ? (heard[0] === 0 ? 'Silent' : `${Math.round((heard[0] ?? 1) * 100)}%`) : 'Changed'
      return (
        <button
          type="button" key={v.start} class="tl-volume" style={box(scale, v)} aria-label={`Loudness ${said}, ${clock(v.start, 1)} to ${clock(v.end, 1)}`} title={`Loudness of this part: ${said}. Click to change it.`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            session.selection.value = { kind: 'range', range: { start: v.start, end: v.end } }
            session.panel.value = 'audio'
          }}
        >
          {wide > 20 && <Icon name={said === 'Silent' ? 'speakerOff' : 'speaker'} size={11} />}
          {wide > 72 && <span class="tabular">{said}</span>}
        </button>
      )
    })}
  </>
)

function Trim({ session, scale }: { session: EditorSession; scale: Scale }) {
  const trim = session.trim.value
  const whole = { start: 0, end: session.duration }
  const pull = (e: PointerEvent, edge: 'start' | 'end'): void => {
    e.stopPropagation()
    e.preventDefault()
    drag(e, (dx) => {
      const t = snap(trim[edge] + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px)
      session.setTrim(resizeRange(trim, edge, t - trim[edge], whole, MIN_ZOOM_SEC))
    })
  }
  const nudge = (e: KeyboardEvent, edge: 'start' | 'end'): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.stopPropagation()
    e.preventDefault()
    session.setTrim(resizeRange(trim, edge, (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 0.1), whole, MIN_ZOOM_SEC))
  }
  const handle = (edge: 'start' | 'end') => (
    <div
      class={`trim-handle ${edge}`} role="slider" tabIndex={0} style={{ left: `${scale.x(trim[edge])}px` }}
      aria-label={edge === 'start' ? 'Start of the video' : 'End of the video'} aria-valuemin={0} aria-valuemax={session.duration}
      aria-valuenow={trim[edge]} aria-valuetext={clock(trim[edge], 1)} title="Drag to shorten the video"
      onPointerDown={(e) => pull(e, edge)} onKeyDown={(e) => nudge(e, edge)}
    />
  )
  return (
    <>
      {trim.start > 0 && <div class="tl-off" style={{ left: 0, width: `${scale.x(trim.start)}px` }} />}
      {trim.end < session.duration && <div class="tl-off" style={{ left: `${scale.x(trim.end)}px`, right: 0 }} />}
      {handle('start')}
      {handle('end')}
    </>
  )
}

/** The marked part, with ends to pull. */
function Marked({ session, scale, range }: { session: EditorSession; scale: Scale; range: TimeRange }) {
  const pull = (e: PointerEvent, edge: 'start' | 'end'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    drag(e, (dx) => {
      const t = snap(range[edge] + dx / scale.px, [session.time.value.moment], SNAP_PX / scale.px)
      session.selection.value = { kind: 'range', range: resizeRange(range, edge, t - range[edge], { start: 0, end: session.duration }, MIN_MARK_SEC) }
    })
  }
  return (
    <div class="tl-mark" style={box(scale, range)}>
      <i class="grip start" title="Pull to change the marked part" onPointerDown={(e) => pull(e, 'start')} />
      <i class="grip end" title="Pull to change the marked part" onPointerDown={(e) => pull(e, 'end')} />
    </div>
  )
}

/** What each row is; a press leads to its settings. */
function RowNames({ session, tops }: { session: EditorSession; tops: boolean }) {
  const row = (name: string, panel: Panel, title: string) => <button type="button" title={title} onClick={() => (session.panel.value = panel)}>{name}</button>
  return (
    <div class="tl-names tl-rows" data-views={session.views.value !== null} data-tops={tops}>
      <span />
      {row('Zooms', 'zoom', 'Click an empty place in this row to add a zoom, or a zoom to change it')}
      {session.views.value && row('Camera', 'camera', 'Whether your face, the screen or both fill the picture')}
      {tops && row('On top', 'text', 'Texts, marks, pictures and videos on top')}
      {row('Sound', 'cuts', 'Drag over this row to mark a part, then cut it out')}
    </div>
  )
}

/** On its own, because it moves with every frame and nothing else has to be drawn again. */
function Playhead({ session, scale, keepInView }: { session: EditorSession; scale: Scale; keepInView(x: number): void }) {
  const x = scale.x(session.time.value.moment)
  const playing = session.playing.value
  const lastX = useRef(-Infinity)
  useLayoutEffect(() => {
    if (playing && Math.abs(x - lastX.current) >= 2) {
      lastX.current = x
      keepInView(x)
    }
  }, [x, playing])
  return <div class="tl-playhead" style={{ transform: `translateX(${x}px)` }} aria-hidden="true"><i /></div>
}

export function Timeline({ session }: { session: EditorSession }) {
  const view = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  const [scrollLeft, setScrollLeft] = useState(0)
  /** 1 = the whole recording fits */
  const zoom = useSignal(1)
  const pendingScroll = useRef<number | null>(null)
  const { duration } = session

  useLayoutEffect(() => {
    const el = view.current!
    const watch = new ResizeObserver(() => setWidth(el.clientWidth))
    watch.observe(el)
    setWidth(el.clientWidth)
    return () => watch.disconnect()
  }, [])

  const fit = Math.max(0.01, (width - 2 * EDGE) / duration)
  const most = Math.max(1, MAX_PX_PER_SEC / fit)
  const px = fit * Math.min(zoom.value, most)
  const scale: Scale = { px, x: (t) => EDGE + t * px }
  const total = Math.max(width, duration * px + 2 * EDGE)

  // the new width has to be there before the view can scroll to it
  useLayoutEffect(() => {
    if (pendingScroll.current === null) return
    view.current!.scrollLeft = pendingScroll.current
    pendingScroll.current = null
  }, [px])

  const setZoom = (next: number, pointerX = width / 2): void => {
    const to = Math.min(most, Math.max(1, next))
    if (to === zoom.value) return
    pendingScroll.current = scrollForScale(view.current!.scrollLeft - EDGE, pointerX, px, fit * to) + EDGE
    zoom.value = to
  }
  // Preact listens passively to wheel events, which could not stop the page from scrolling
  const onWheel = useRef<(e: WheelEvent) => void>(() => undefined)
  onWheel.current = (e) => {
    const el = view.current!
    if (e.ctrlKey) {
      e.preventDefault()
      setZoom(zoom.value * Math.exp(-e.deltaY * 0.0022), e.clientX - el.getBoundingClientRect().left)
    } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
  }
  useEffect(() => {
    const el = view.current!
    const listen = (e: WheelEvent): void => onWheel.current(e)
    el.addEventListener('wheel', listen, { passive: false })
    return () => el.removeEventListener('wheel', listen)
  }, [])

  const timeAt = (e: { clientX: number }): number => {
    const el = view.current!
    const t = (e.clientX - el.getBoundingClientRect().left + el.scrollLeft - EDGE) / px
    return Math.max(0, Math.min(duration, t))
  }
  const seek = (e: { clientX: number }): void => session.player.value?.seekMoment(timeAt(e))

  const scrub = (e: PointerEvent): void => {
    if (e.button !== 0) return
    session.player.value?.pause()
    seek(e)
    drag(e, (_dx, _dy, m) => seek(m))
  }
  /** a click goes there, dragging marks a part */
  const mark = (e: PointerEvent): void => {
    if (e.button !== 0) return
    const from = timeAt(e)
    drag(e, (_dx, _dy, m) => {
      const to = timeAt(m)
      const range = { start: Math.min(from, to), end: Math.max(from, to) }
      session.selection.value = range.end - range.start >= MIN_MARK_SEC ? { kind: 'range', range } : null
    }, (moved) => {
      if (moved) return
      session.selection.value = null
      seek(e)
    })
  }

  const chosen = session.selection.value
  const { overlays, texts, marks } = session.project.value
  const tops = [overlays, texts, marks].some((x) => x && x.length > 0)
  return (
    <section class="timeline" aria-label="Timeline">
      <RowNames session={session} tops={tops} />
      <div class="tl-view" ref={view} onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}>
        <div class="tl-content tl-rows" data-views={session.views.value !== null} data-tops={tops} style={{ width: `${total}px` }}>
          <div class="tl-scrub" onPointerDown={scrub}>
            <Ruler scale={scale} duration={duration} from={(scrollLeft - 100) / px} to={(scrollLeft + width) / px} />
            <ChapterFlags session={session} scale={scale} />
            <CommentPins session={session} scale={scale} />
          </div>
          <ZoomLane session={session} scale={scale} timeAt={timeAt} />
          {session.views.value && <ViewLane session={session} scale={scale} />}
          {tops && <TopLane session={session} scale={scale} />}
          <div class="tl-lane sound" aria-label="Sound" onPointerDown={mark}>
            <Waveform session={session} scale={scale} scrollLeft={scrollLeft} width={width} />
            <Cuts session={session} scale={scale} />
            <Speeds session={session} scale={scale} />
            <HiddenBars session={session} scale={scale} />
            <Volumes session={session} scale={scale} />
            <Mistakes session={session} scale={scale} />
            {chosen?.kind === 'range' && <Marked session={session} scale={scale} range={chosen.range} />}
          </div>
          <Trim session={session} scale={scale} />
          <Playhead
            session={session} scale={scale}
            keepInView={(x) => {
              const el = view.current!
              if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft) el.scrollLeft = x - 60
            }}
          />
        </div>
      </div>
      <div class="tl-zoom">
        <IconButton icon="minus" label="See more of the timeline (Ctrl + mouse wheel)" disabled={zoom.value <= 1} onClick={() => setZoom(zoom.value / 1.6)} />
        <input
          type="range" aria-label="Timeline scale" title="Timeline scale (Ctrl + mouse wheel)" min={0} max={1} step={0.001} value={most > 1 ? Math.log(Math.min(zoom.value, most)) / Math.log(most) : 0}
          onInput={(e) => setZoom(most ** Number(e.currentTarget.value))}
        />
        <IconButton icon="plus" label="See the timeline in more detail (Ctrl + mouse wheel)" disabled={zoom.value >= most} onClick={() => setZoom(zoom.value * 1.6)} />
      </div>
    </section>
  )
}
