import { useComputed } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Voiceover } from './narration'
import { retext } from '../shared/ai/apply'
import { LANGUAGES } from '../shared/captions/languages'
import { changeCamera, resetCamera } from '../shared/edit/cameraMoves'
import { clock } from '../shared/edit/timeAxis'
import { volumeAt, type SoundTrack } from '../shared/edit/volumes'
import { GLASS_SIZE } from '../shared/planner/magnifier'
import type { ZoomBlock } from '../shared/planner/projectEdits'
import {
  ASPECTS, CORNERS, VIEWS, DEFAULT_BACKGROUND_COLOR, MOST_CLOSER, MOST_EARLIER_SEC, MOST_VOLUME, NORMAL_STAY_SEC, SPEED_RATES, type BackgroundStyle, type CameraMove, type CaptionSegment, type Corner, type MotionSettings,
  type ProjectFile, type TimeRange, type VideoAspect
} from '../shared/recording/types'
import { gradientOf, hexToRgb } from '../shared/render/style'
import { viewAspectOf } from '../shared/render/scenePlan'
import { WALLPAPERS, wallpaperCss } from '../shared/render/wallpapers'
import type { EditorSession, Panel } from './editorSession'
import { sanitizeMotion } from '../shared/recording/project'
import { api, failed, remember, settings, toast } from './store'
import { VIEW_NAMES } from './timeline'
import { Ask } from './askPanel'
import { Chapters } from './chaptersPanel'
import { Hide } from './hide'
import { OnTop } from './onTop'
import { SavedStyles } from './savedStyles'
import { TextsAndMarks } from './textsAndMarks'
import { Brackets, drag, Group, Icon, Segmented, Slider, Switch, type IconName } from './ui'

/** In groups: what does it all, the picture, the words, and what is added or taken away. */
const TAB_GROUPS: ReadonlyArray<ReadonlyArray<{ id: Panel; name: string; icon: IconName; title?: string }>> = [
  [{ id: 'ask', name: 'Edit with AI', icon: 'ask' }],
  [
    { id: 'cuts', name: 'Cuts', icon: 'scissors', title: 'Cuts and pauses' },
    { id: 'zoom', name: 'Zoom', icon: 'zoom' },
    { id: 'camera', name: 'Camera', icon: 'camera' },
    { id: 'cursor', name: 'Pointer', icon: 'cursor' },
    { id: 'look', name: 'Look', icon: 'look' }
  ],
  [
    { id: 'captions', name: 'Captions', icon: 'captions' },
    { id: 'chapters', name: 'Chapters', icon: 'chapters' },
    { id: 'audio', name: 'Sound', icon: 'speaker' }
  ],
  [
    { id: 'text', name: 'Text', icon: 'text', title: 'Texts and marks' },
    { id: 'top', name: 'Media', icon: 'layers', title: 'Pictures and videos' },
    { id: 'hide', name: 'Hide', icon: 'hide', title: 'Hide something private' }
  ]
]
const TABS = TAB_GROUPS.flat()

type P = { session: EditorSession }

// ---------- look ----------

const SHAPES: Record<VideoAspect, [name: string, use: string]> = {
  '16:9': ['Wide', 'The shape of your screen, for YouTube'],
  '9:16': ['Vertical', 'Shorts, Reels and TikTok'],
  '1:1': ['Square', 'Square, for feeds'],
  '4:5': ['Portrait', 'Portrait, for Instagram']
}
const COLORS = [DEFAULT_BACKGROUND_COLOR, '#e8590c', '#d6336c', '#2b8a3e', '#0b7285', '#343a40', '#f1ede4', '#0f0f10']

function Shapes({ session }: P) {
  const now = session.project.value.aspect ?? '16:9'
  return (
    <div class="shapes" role="radiogroup" aria-label="Shape of the video">
      {ASPECTS.map((a) => {
        const ratio = viewAspectOf(a) ?? 16 / 9
        return (
          <button
            type="button" key={a} role="radio" aria-checked={a === now} title={SHAPES[a][1]}
            onClick={() => session.edit((p) => ({ ...p, aspect: a }))}
          >
            <i style={ratio >= 1 ? { width: '26px', height: `${26 / ratio}px` } : { height: '26px', width: `${26 * ratio}px` }} />
            {SHAPES[a][0]}
          </button>
        )
      })}
    </div>
  )
}

function Look({ session }: P) {
  const bg = session.project.value.background
  const set = (change: Partial<BackgroundStyle>, key: string | null = null): void =>
    session.edit((p) => ({ ...p, background: { ...p.background, ...change } }), key)
  const colored = bg.backdrop === 'solid' || bg.backdrop === 'gradient'
  const swatch = (c: string): string => {
    if (bg.backdrop === 'solid') return c
    const { from, to } = gradientOf(hexToRgb(c))
    return `linear-gradient(135deg, rgb(${from.r} ${from.g} ${from.b}), rgb(${to.r} ${to.g} ${to.b}))`
  }
  const pick = async (): Promise<void> => {
    try {
      const image = await api.pickBackground(session.dir)
      if (image) set({ backdrop: 'image', image })
    } catch (e) {
      failed('Could not use this picture.')(e)
    }
  }
  return (
    <>
      <Group title="Shape"><Shapes session={session} /></Group>
      <Group title="Background">
        <Segmented
          label="Kind of background" value={bg.backdrop === 'gradient' || bg.backdrop === 'solid' ? 'color' : (bg.backdrop ?? 'wallpaper')}
          options={[
            { value: 'wallpaper', label: 'Preset' },
            { value: 'color', label: 'Color' },
            { value: 'image', label: 'Picture' },
            { value: 'blur', label: 'Blur', title: 'A soft, dark copy of the recording' }
          ]}
          onChange={(v) => {
            if (v === 'image') return bg.image ? set({ backdrop: 'image' }) : void pick()
            set({ backdrop: v === 'color' ? 'gradient' : v })
          }}
        />
        {(bg.backdrop ?? 'wallpaper') === 'wallpaper' && (
          <div class="wallpapers" role="radiogroup" aria-label="Background">
            {WALLPAPERS.map((w) => (
              <button
                type="button" key={w.id} role="radio" aria-checked={w.id === bg.wallpaper} aria-label={w.name} title={w.name}
                style={{ background: wallpaperCss(w) }} onClick={() => set({ wallpaper: w.id })}
              />
            ))}
          </div>
        )}
        {colored && (
          <>
            <div class="swatches" role="radiogroup" aria-label="Color">
              {COLORS.map((c) => (
                <button type="button" key={c} role="radio" aria-checked={c === bg.color} aria-label={c} style={{ background: swatch(c) }} onClick={() => set({ color: c })} />
              ))}
              <label class="own-color" title="Your own color">
                <span class="sr-only">Your own color</span>
                <input type="color" value={bg.color} onInput={(e) => set({ color: e.currentTarget.value }, 'color')} />
              </label>
            </div>
            <Switch on={bg.backdrop === 'gradient'} label="Gradient" onChange={(on) => set({ backdrop: on ? 'gradient' : 'solid' })} />
          </>
        )}
        {bg.backdrop === 'image' && (
          <button type="button" class="button wide" onClick={() => void pick()}><Icon name="image" />Choose another picture</button>
        )}
      </Group>
      <Group title="Frame">
        <Slider label="Margin" value={bg.paddingPx} min={0} max={200} step={1} normal={48} show={(v) => `${v}`} onChange={(paddingPx) => set({ paddingPx }, 'padding')} />
        <Slider label="Round corners" value={bg.cornerRadiusPx} min={0} max={80} step={1} normal={20} show={(v) => `${v}`} onChange={(cornerRadiusPx) => set({ cornerRadiusPx }, 'corners')} />
      </Group>
      <SavedStyles session={session} />
    </>
  )
}

// ---------- zoom ----------

/** The recorded screen with a viewfinder on it: drag it to where the zoom should look. */
function FocusPad({ session, block }: P & { block: ZoomBlock }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const pad = useRef<HTMLDivElement>(null)
  const { screen } = session.meta.manifest
  const { moment } = session.time.value
  const player = session.player.value
  useLayoutEffect(() => {
    const c = canvas.current!
    const draw = (): void => player?.drawRecorded(c.getContext('2d')!, c.width, c.height)
    draw()
    const later = window.setTimeout(draw, 150) // a jump delivers its picture a moment later
    return () => window.clearTimeout(later)
  }, [player, session.playing.value ? 0 : moment])
  const view = viewAspectOf(session.project.value.aspect)
  // the glass covers a part of the shorter side of what the camera shows
  const short = screen.height * Math.min(1, view ?? 1)
  const h = (block.glass ? (GLASS_SIZE * short) / screen.height : 1) / block.scale
  const w = block.glass ? (h * screen.height) / screen.width : view ? (h * screen.height * view) / screen.width : h
  const clamp = (v: number, size: number): number => Math.min(1 - size / 2, Math.max(size / 2, v))
  const cx = clamp(block.center.x / screen.width, w)
  const cy = clamp(block.center.y / screen.height, h)
  const place = (x: number, y: number, key: string): void =>
    session.changeZoom(block, { center: { x: clamp(x, w) * screen.width, y: clamp(y, h) * screen.height } }, key)
  const begin = (e: PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const r = pad.current!.getBoundingClientRect()
    const onFinder = (e.target as HTMLElement).closest('.finder') !== null
    // pressing beside the viewfinder brings it there
    const x0 = onFinder ? cx : (e.clientX - r.left) / r.width
    const y0 = onFinder ? cy : (e.clientY - r.top) / r.height
    const key = `focus-${Date.now()}`
    if (!onFinder) place(x0, y0, key)
    drag(e, (dx, dy) => place(x0 + dx / r.width, y0 + dy / r.height, key))
  }
  const nudge = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    place(cx + by[0]! * 0.01, cy + by[1]! * 0.01, 'nudge')
  }
  return (
    <div class="focus-pad" ref={pad} style={{ aspectRatio: `${screen.width} / ${screen.height}` }} onPointerDown={begin}>
      <canvas ref={canvas} width={560} height={Math.round((560 * screen.height) / screen.width)} aria-hidden="true" />
      <div
        class={`finder ${block.glass ? 'round' : ''}`} tabIndex={0} role="application" aria-label="Where the zoom looks. Move it with the arrow keys." onKeyDown={nudge}
        style={{ left: `${(cx - w / 2) * 100}%`, top: `${(cy - h / 2) * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
      >
        {!block.glass && <Brackets />}
      </div>
    </div>
  )
}

const seconds = (v: number): string => (v < 0.05 ? 'On time' : `${v.toFixed(1)} s`)
const blurName = (v: number): string => (v === 0 ? 'Off' : `${Math.round(v * 100)}%`)

/** How the camera moves, for all zooms of the video. */
function Movement({ session }: P) {
  const { motion = {}, autoZoom } = session.project.value
  const set = (change: MotionSettings, key: string | null = null): void => session.edit((p) => ({ ...p, motion: { ...p.motion, ...change } }), key)
  const same = JSON.stringify(sanitizeMotion(motion)) === JSON.stringify(sanitizeMotion(settings.value?.motion))
  return (
    <Group title="Movement">
      <Segmented
        label="Speed of the camera" value={motion.speed ?? 'normal'} onChange={(speed) => set({ speed })}
        options={[
          { value: 'calm', label: 'Calm', title: 'Slow and soft, for things to look at' },
          { value: 'normal', label: 'Normal' },
          { value: 'quick', label: 'Quick', title: 'There in half a second' },
          { value: 'instant', label: 'Instant', title: 'Cuts to the place without moving' }
        ]}
      />
      <Slider label="Motion blur" value={motion.blur ?? 1} min={0} max={2} step={0.05} normal={1} show={blurName} onChange={(blur) => set({ blur }, 'blur')} />
      {autoZoom !== false && (
        <>
          <Slider label="Early for a click" value={motion.leadSec ?? 0} min={0} max={1.5} step={0.1} normal={0} show={seconds} onChange={(leadSec) => set({ leadSec }, 'lead')} />
          <Slider label="Stays afterwards" value={motion.staySec ?? NORMAL_STAY_SEC} min={0.5} max={6} step={0.1} normal={NORMAL_STAY_SEC} show={seconds} onChange={(staySec) => set({ staySec }, 'stay')} />
        </>
      )}
      {!same && (
        <button
          type="button" class="button wide" title="Every new recording will move like this one"
          onClick={() => {
            remember({ motion: sanitizeMotion(motion) })
            toast('info', 'New recordings will move like this one.')
          }}
        >
          <Icon name="check" />Use for new recordings
        </button>
      )}
    </Group>
  )
}

function Zoom({ session }: P) {
  const block = session.selectedZoom.value
  const { zoomStrength, zooms, autoZoom } = session.project.value
  const off = session.zooms.value.filter((z) => z.disabled)
  const count = session.zooms.value.length - off.length
  if (session.meta.manifest.cameraOnly) {
    return (
      <>
        <p class="nothing">There is no screen in this recording to zoom into. You can come closer to your face instead.</p>
        <button type="button" class="button wide" onClick={() => (session.panel.value = 'camera')}><Icon name="camera" />Go to camera</button>
      </>
    )
  }
  if (block) {
    const edited = !block.added && zooms.some((z) => z.id === block.id)
    return (
      <>
        <Group title={block.added ? 'Your own zoom' : 'Where it looks'}>
          <Segmented
            label="Kind of zoom" value={block.glass ? 'glass' : 'camera'} onChange={(v) => session.changeZoom(block, { glass: v === 'glass' })}
            options={[
              { value: 'camera', label: 'Whole picture' },
              { value: 'glass', label: 'Magnifying glass', title: 'Enlarges one spot, everything around it stays visible' }
            ]}
          />
          <FocusPad session={session} block={block} />
          <Slider label="Closeness" value={block.scale} min={1.1} max={4} step={0.05} normal={2} show={(v) => `${v.toFixed(2)}×`} onChange={(scale) => session.changeZoom(block, { scale }, 'scale')} />
          <Switch on={!block.still} label="Follow the pointer" hint={`Off: the ${block.glass ? 'glass' : 'camera'} stays put`} onChange={(on) => session.changeZoom(block, { still: !on })} />
          {session.project.value.motion?.speed !== 'instant' && (
            <Switch on={block.instant} label="Instant" hint={block.glass ? 'It pops up without growing' : 'Cuts there and back without moving'} onChange={(instant) => session.changeZoom(block, { instant })} />
          )}
        </Group>
        <div class="row">
          {edited && (
            <button type="button" class="button" onClick={() => session.edit((p) => ({ ...p, zooms: p.zooms.filter((z) => z.id !== block.id) }))}>
              <Icon name="restore" />Automatic
            </button>
          )}
          <button type="button" class="button" onClick={() => session.deleteZoom(block)}><Icon name="trash" />Remove</button>
          <button type="button" class="button quiet" onClick={() => (session.selection.value = null)}>Done</button>
        </div>
      </>
    )
  }
  return (
    <>
      <Group title="All zooms">
        <Switch
          on={autoZoom !== false} label="Automatic zooms" hint="Off: only the zooms you make yourself"
          onChange={(on) => session.edit(({ autoZoom: _, ...p }) => (on ? p : { ...p, autoZoom: false }))}
        />
        <Slider label="Strength" value={zoomStrength ?? 1} min={0.5} max={1.8} normal={1} onChange={(v) => session.edit((p) => ({ ...p, zoomStrength: v }), 'strength')} />
        <p class="fine">
          {count === 0 ? 'There are no zooms in this video.' : `${count} ${count === 1 ? 'zoom' : 'zooms'}. Click one below to change it.`}
        </p>
        <button type="button" class="button wide" onClick={() => session.addZoom(session.time.value.moment)}><Icon name="plus" />Add a zoom here</button>
        {off.length > 0 && (
          <button
            type="button" class="button wide"
            onClick={() => session.edit((p) => ({ ...p, zooms: p.zooms.map(({ disabled: _, ...z }) => z) }))}
          >
            <Icon name="restore" />Bring back {off.length} removed
          </button>
        )}
      </Group>
      {(count > 0 || autoZoom !== false) && <Movement session={session} />}
    </>
  )
}

// ---------- pointer, camera, sound ----------

function Pointer({ session }: P) {
  const c = session.project.value.cursor ?? {}
  const set = (change: NonNullable<ProjectFile['cursor']>, key: string | null = null): void => session.edit((p) => ({ ...p, cursor: { ...p.cursor, ...change } }), key)
  if (session.meta.manifest.cursorInVideo) return <p class="nothing">The pointer is part of this recording, so it cannot be changed.</p>
  return (
    <Group>
      <Switch on={!c.hidden} label="Show the pointer" onChange={(on) => set({ hidden: !on })} />
      {!c.hidden && (
        <>
          <Slider label="Size" value={c.size ?? 1} min={0.5} max={2.5} step={0.05} normal={1} onChange={(size) => set({ size }, 'cursor')} />
          <Switch on={c.clicks !== false} label="Highlight clicks" onChange={(clicks) => set({ clicks })} />
        </>
      )}
    </Group>
  )
}

const CORNER_NAMES: Record<Corner, string> = { tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' }

/** The camera only in the part chosen in the timeline. */
function CameraThere({ session, part }: P & { part: TimeRange }) {
  const { cameraMoves = [], webcamBubble } = session.project.value
  const middle = (part.start + part.end) / 2
  const now = cameraMoves.find((m) => m.start <= middle && m.end > middle)
  const changed = cameraMoves.some((m) => m.start < part.end && m.end > part.start)
  const set = (change: Omit<CameraMove, 'start' | 'end'>, key: string | null = null): void => session.edit((p) => changeCamera(p, part, change), key)
  const corner = now?.corner ?? webcamBubble?.corner ?? 'br'
  return (
    <>
      <div class="corners" role="radiogroup" aria-label="Corner in this part">
        {CORNERS.map((c) => (
          <button type="button" key={c} class={c} role="radio" aria-checked={corner === c} aria-label={CORNER_NAMES[c]} title={`${CORNER_NAMES[c]}, only in this part`} onClick={() => set({ corner: c })}><i /></button>
        ))}
      </div>
      <Slider label="Closer to your face" value={now?.closer ?? 1} min={1} max={MOST_CLOSER} step={0.05} normal={1} onChange={(closer) => set({ closer }, `closer-${part.start}`)} />
      <Switch on={now?.hidden !== true} label="Small camera in this part" onChange={(on) => set({ hidden: !on })} />
      {changed && <button type="button" class="button" onClick={() => session.edit((p) => resetCamera(p, part))}><Icon name="restore" />Reset camera here</button>}
    </>
  )
}

/** Closer to the face: in the part marked in the timeline, or in the whole video. */
function OnlyCamera({ session }: P) {
  const { cameraMoves = [] } = session.project.value
  const s = session.selection.value
  const part = s?.kind === 'range' ? s.range : { start: 0, end: session.duration }
  const middle = (part.start + part.end) / 2
  const closer = cameraMoves.find((m) => m.start <= middle && m.end > middle)?.closer ?? 1
  return (
    <>
      <Slider label="Closer to your face" value={closer} min={1} max={MOST_CLOSER} step={0.05} normal={1} onChange={(v) => session.edit((p) => changeCamera(p, part, { closer: v }), `closer-${part.start}`)} />
      <p class="fine">{s?.kind === 'range' ? 'Only in the marked part.' : 'In the whole video. Mark a part in the timeline to come closer only there.'}</p>
      {cameraMoves.length > 0 && <button type="button" class="button wide" onClick={() => session.edit(({ cameraMoves: _, ...p }) => p)}><Icon name="restore" />Never closer</button>}
    </>
  )
}

/** For the part chosen in the timeline, or for the whole video. */
function Views({ session }: P) {
  const chosen = session.selectedView.value
  const { autoViews, views = [] } = session.project.value
  return (
    <Group title="Face and screen">
      <Switch
        on={autoViews === true} label="Change by itself" hint="Your face while the screen stands still, the screen once something happens"
        onChange={(on) => session.edit(({ autoViews: _, ...p }) => (on ? { ...p, autoViews: true } : p))}
      />
      {chosen ? (
        <>
          <p class="fine">{clock(chosen.start, 1)} to {clock(chosen.end, 1)}{chosen.own ? ', chosen by you' : ''}</p>
          <Segmented
            label="View of this part" value={chosen.view} onChange={(v) => session.changeView(chosen, v)}
            options={VIEWS.map((v) => ({ value: v, label: VIEW_NAMES[v] }))}
          />
          {chosen.own && <button type="button" class="button" onClick={() => session.changeView(chosen, null)}><Icon name="restore" />{autoViews ? 'Let Zoomies decide' : 'Back to the screen'}</button>}
          <CameraThere session={session} part={chosen} />
        </>
      ) : <p class="fine">Choose a part in the timeline to change it, or press 1 (face), 2 (both) or 3 (screen) to change it from the playhead on.</p>}
      {views.length > 0 && !chosen && <button type="button" class="button" onClick={() => session.edit(({ views: _, ...p }) => p)}><Icon name="restore" />Undo all my changes of view</button>}
    </Group>
  )
}

function Camera({ session }: P) {
  if (!session.load.media.webcam) return <p class="nothing">There is no camera in this recording. Switch it on before you record next time.</p>
  const w = session.project.value.webcamBubble ?? { enabled: true }
  const set = (change: Partial<typeof w>, key: string | null = null): void => session.edit((p) => ({ ...p, webcamBubble: { enabled: true, ...p.webcamBubble, ...change } }), key)
  if (session.meta.manifest.cameraOnly) {
    return (
      <>
        <Group title="Your camera is the picture">
          <Switch on={w.mirror === true} label="Mirror" onChange={(mirror) => set({ mirror })} />
        </Group>
        <Group title="Closer"><OnlyCamera session={session} /></Group>
      </>
    )
  }
  return (
    <>
    {w.enabled && <Views session={session} />}
    <Group title={w.enabled ? 'Camera' : undefined}>
      <Switch on={w.enabled} label="Show the camera" onChange={(enabled) => set({ enabled })} />
      {w.enabled && (
        <>
          <Segmented
            label="Shape" value={w.shape ?? 'rounded'} onChange={(shape) => set({ shape })}
            options={[{ value: 'rounded', label: 'Rounded' }, { value: 'circle', label: 'Circle' }]}
          />
          <div class="corners" role="radiogroup" aria-label="Corner">
            {CORNERS.map((c) => (
              <button type="button" key={c} class={c} role="radio" aria-checked={(w.corner ?? 'br') === c} aria-label={CORNER_NAMES[c]} title={CORNER_NAMES[c]} onClick={() => set({ corner: c })}><i /></button>
            ))}
          </div>
          <Slider label="Size" value={w.size ?? 1} min={0.5} max={2} step={0.05} normal={1} onChange={(size) => set({ size }, 'webcam')} />
          <Switch on={w.mirror === true} label="Mirror" onChange={(mirror) => set({ mirror })} />
          <p class="fine">It moves out of the way by itself when the video zooms in.</p>
        </>
      )}
    </Group>
    {w.enabled && (
      <Group title="Lips and voice">
        <Slider
          label="Camera earlier" value={session.project.value.cameraEarlierSec ?? 0} min={-MOST_EARLIER_SEC} max={MOST_EARLIER_SEC} step={0.02} normal={0}
          show={(v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} s`} onChange={(sec) => session.edit((p) => ({ ...p, cameraEarlierSec: sec }), 'camera-earlier')}
        />
        <p class="fine">If your lips move after your voice, move this to the right. Recordings made before version 0.21 often need 0.15 to 0.4 s.</p>
      </Group>
    )}
    </>
  )
}

/** The part marked in the timeline, and what can be done with it. */
function MarkedPart({ session }: P) {
  const chosen = session.selection.value
  if (chosen?.kind === 'cut') {
    return (
      <Group title="Left out">
        <p class="fine tabular">{clock(chosen.range.start, 1)} to {clock(chosen.range.end, 1)} of the recording is not in the video.</p>
        <button type="button" class="button primary wide" onClick={() => session.bringBack(chosen.range)}><Icon name="restore" />Bring it back</button>
      </Group>
    )
  }
  if (chosen?.kind !== 'range') {
    return (
      <Group title="Cut something out">
        <p class="fine">Drag over the sound in the timeline to mark a part. Nothing is lost: a cut stays visible there, and a double-click brings it back.</p>
        <button type="button" class="button wide" title="X" onClick={() => session.beginCut()}><Icon name="scissors" />Mark a part here</button>
      </Group>
    )
  }
  const { range } = chosen
  return (
    <Group title="Marked part">
      <p class="fine tabular">{clock(range.start, 1)} to {clock(range.end, 1)}. Pull its ends in the timeline to change it.</p>
      <button type="button" class="button primary wide" title="X or Delete" onClick={() => session.cutOut(range)}><Icon name="scissors" />Cut out {clock(range.end - range.start, 1)}</button>
      {(session.load.media.micAudio || session.load.media.systemAudio) && (
        <button type="button" class="button wide" onClick={() => (session.panel.value = 'audio')}><Icon name="speaker" />Change its loudness</button>
      )}
      <button type="button" class="button quiet wide" onClick={() => (session.selection.value = null)}>Cancel</button>
    </Group>
  )
}

function Cuts({ session }: P) {
  const { project, load, duration, looking } = session
  const { captions, cutRepeats, cutSilences, speeds = [] } = project.value
  const fast = session.selectedSpeed.value
  const quiet = load.cuts.reduce((a, c) => a + c.end - c.start, 0)
  const heard = (captions?.segments.length ?? 0) > 0
  return (
    <>
      {!fast && <MarkedPart session={session} />}
      <Group title="Pauses">
        <Switch
          on={cutSilences !== false} label="Cut out pauses"
          hint={quiet >= 0.5 ? `${load.cuts.length} found, ${clock(quiet)} of ${clock(duration)}` : 'None found in this recording'}
          onChange={(on) => session.edit((p) => ({ ...p, cutSilences: on }))}
        />
      </Group>
      <Group title="Said twice">
        {heard ? (
          <Switch
            on={cutRepeats !== false} label="Cut out repeated sentences"
            hint={captions!.repeats?.length ? `${captions!.repeats.length} found; the last one stays` : 'None found in this recording'}
            onChange={(on) => session.edit((p) => ({ ...p, cutRepeats: on }))}
          />
        ) : (
          <>
            <p class="fine">Sentences you began and said again are found once there are captions.</p>
            <button type="button" class="button wide" onClick={() => (session.panel.value = 'captions')}><Icon name="captions" />Go to captions</button>
          </>
        )}
      </Group>
      <Group title="Waiting">
        {fast ? (
          <>
            <p class="fine">{clock(fast.start, 1)} to {clock(fast.end, 1)}: {clock(fast.end - fast.start, 1)} in {((fast.end - fast.start) / fast.rate).toFixed(1)} s, without sound</p>
            <Segmented
              label="Speed of this part" value={fast.rate} onChange={(rate) => session.setSpeed(fast, rate)}
              options={SPEED_RATES.map((r) => ({ value: r as number, label: `${r}×` }))}
            />
            <button type="button" class="button" onClick={() => session.setSpeed(fast, null)}><Icon name="restore" />Normal speed</button>
          </>
        ) : (
          <>
            <p class="fine">Installing, loading, building: viewers see it, but it is over in a few seconds. Or mark any part in the timeline and press Speed up.</p>
            <button type="button" class="button wide" disabled={looking.value === 'waits'} onClick={() => void session.speedUpWaits()}>
              <Icon name="faster" />{looking.value === 'waits' ? 'Looking for it…' : 'Speed up waiting'}
            </button>
            {speeds.length > 0 && <button type="button" class="button wide" onClick={() => session.edit(({ speeds: _, ...p }) => p)}><Icon name="restore" />All at normal speed</button>}
          </>
        )}
      </Group>
    </>
  )
}

const level = (v: number): string => (v === 0 ? 'Off' : `${Math.round(v * 100)}%`)

/** Only the part that is marked in the timeline. */
function PartVolume({ session }: P) {
  const chosen = session.selection.value
  const { micAudio, systemAudio } = session.load.media
  const { volumes } = session.project.value
  if (!micAudio && !systemAudio) return null
  if (chosen?.kind !== 'range') {
    return (
      <Group title="Only a part">
        <p class="fine">Drag over the sound in the timeline to mark a part, and make only that quieter or silent.</p>
        {volumes && <button type="button" class="button wide" onClick={() => session.edit(({ volumes: _, ...p }) => p)}><Icon name="restore" />The same loudness everywhere</button>}
      </Group>
    )
  }
  const { range } = chosen
  const now = (track: SoundTrack): number => volumeAt(volumes, track, (range.start + range.end) / 2)
  const changed = volumes?.some((v) => v.start < range.end && v.end > range.start)
  return (
    <Group title={`Only ${clock(range.start, 1)} to ${clock(range.end, 1)}`}>
      {micAudio && <Slider label="Microphone here" value={now('mic')} min={0} max={MOST_VOLUME} normal={1} show={level} onChange={(mic) => session.setVolume(range, { mic }, 'part-mic')} />}
      {systemAudio && <Slider label="Computer here" value={now('system')} min={0} max={MOST_VOLUME} normal={1} show={level} onChange={(system) => session.setVolume(range, { system }, 'part-system')} />}
      <div class="row">
        <button type="button" class="button" onClick={() => session.setVolume(range, { mic: 0, system: 0 })}><Icon name="speakerOff" />Silent</button>
        {changed && <button type="button" class="button" onClick={() => session.setVolume(range, { mic: 1, system: 1 })}><Icon name="restore" />As the rest</button>}
      </div>
    </Group>
  )
}

function Sound({ session }: P) {
  const { project, load, voice } = session
  const { audio } = project.value
  const { micAudio, systemAudio } = load.media
  const set = (change: NonNullable<ProjectFile['audio']>): void => session.edit((p) => ({ ...p, audio: { ...p.audio, ...change } }), `sound-${Object.keys(change).join()}`)
  const noise = audio?.clean === false ? 'Fans, typing and hum between your words'
    : { making: 'Listening to your recording…', cleaned: 'Found some and took it out', ready: 'None found in this recording', failed: 'This did not work; you hear the recording as it is' }[voice.value]
  return (
    <>
      <Group title="Voiceover">
        <Voiceover session={session} />
        {project.value.narration && (
          <>
            <p class="fine">Starts at {clock(project.value.narration.start, 1)} in the finished video.</p>
            <Slider
              label="Voiceover"
              value={project.value.narration.gain}
              min={0}
              max={2}
              normal={1}
              show={level}
              onChange={(gain) => session.edit((p) => ({ ...p, narration: { ...p.narration!, gain } }), 'narration-gain')}
            />
          </>
        )}
      </Group>
      {session.selection.value?.kind === 'range' && <PartVolume session={session} />}
      {micAudio && (
        <Group title="Your voice">
          <Switch on={audio?.clean !== false} label="Remove noise" hint={noise} onChange={(on) => set({ clean: on ? undefined : false })} />
          <Switch on={audio?.even !== false} label="Even loudness" hint="As loud as other videos, all the way through" onChange={(on) => set({ even: on ? undefined : false })} />
        </Group>
      )}
      <Group title="Volume">
        {micAudio && <Slider label="Microphone" value={audio?.mic ?? 1} min={0} max={2} normal={1} show={level} onChange={(mic) => set({ mic })} />}
        {systemAudio && <Slider label="Computer" value={audio?.system ?? 1} min={0} max={2} normal={1} show={level} onChange={(system) => set({ system })} />}
        {!micAudio && !systemAudio && <p class="fine">This recording has no sound.</p>}
      </Group>
      {session.selection.value?.kind !== 'range' && <PartVolume session={session} />}
    </>
  )
}

// ---------- captions ----------

function CaptionRow({ session, segment, active, out }: P & { segment: CaptionSegment; active: boolean; out: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const row = useRef<HTMLDivElement>(null)
  const playing = session.playing.value
  useEffect(() => {
    if (active && playing) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active, playing])
  const save = (): void => {
    const text = draft?.trim()
    setDraft(null)
    if (text === undefined || text === segment.text) return
    session.edit((p) => {
      const c = p.captions!
      return { ...p, captions: { ...c, segments: c.segments.flatMap((s) => (s.id !== segment.id ? [s] : text ? [retext(s, text)] : [])) } }
    })
  }
  return (
    <div class="caption-row" ref={row} data-active={active} data-out={out}>
      <button type="button" class="tabular" title="Go there" onClick={() => session.player.value?.seekMoment(segment.startSec + 0.05)}>{clock(segment.startSec)}</button>
      <input
        value={draft ?? segment.text} aria-label={`Caption at ${clock(segment.startSec)}`} maxLength={300}
        onInput={(e) => setDraft(e.currentTarget.value)} onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') { setDraft(null); e.stopPropagation() }
        }}
      />
      {out
        ? <button type="button" class="line-cut" title="Bring this line back into the video" aria-label="Bring this line back into the video" onClick={() => session.bringBack({ start: segment.startSec, end: segment.endSec })}><Icon name="restore" size={14} /></button>
        : <button type="button" class="line-cut" title="Cut this line out of the video" aria-label="Cut this line out of the video" onClick={() => session.cutOut(session.lineOf(segment))}><Icon name="scissors" size={14} /></button>}
    </div>
  )
}

/** A name that was heard wrong is wrong everywhere. */
function Replace({ session }: P) {
  const [find, setFind] = useState('')
  const [by, setBy] = useState('')
  const go = (e: Event): void => {
    e.preventDefault()
    const times = session.replaceWord(find, by)
    if (times === 0) return toast('info', `“${find.trim()}” is not in the captions.`)
    toast('info', `Changed ${times === 1 ? 'once' : `${times} times`}.`, { label: 'Undo', run: () => session.undo() })
    setFind('')
    setBy('')
  }
  return (
    <form class="replace" onSubmit={go}>
      <input value={find} placeholder="Heard wrong" aria-label="Word to replace everywhere" maxLength={100} onInput={(e) => setFind(e.currentTarget.value)} />
      <input value={by} placeholder="Right" aria-label="What it should be" maxLength={100} onInput={(e) => setBy(e.currentTarget.value)} />
      <button type="submit" class="button wide" disabled={!find.trim() || !by.trim()}>Change it everywhere</button>
    </form>
  )
}

/** Accented speech is easily taken for the speaker's own language, so it can be said. For the next captions that are made. */
const Language = () => (
  <label class="field-label">
    <span>You speak</span>
    <select value={settings.value?.language ?? ''} onChange={(e) => remember({ language: e.currentTarget.value || null })}>
      <option value="">Find out by itself</option>
      {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  </label>
)

function Captions({ session }: P) {
  const { captions } = session.project.value
  const work = session.captioning.value
  const { micAudio, systemAudio } = session.load.media
  const active = useComputed(() => {
    const segs = session.project.value.captions?.segments
    if (!segs || segs.length === 0) return null
    const { moment } = session.time.value
    let lo = 0
    let hi = segs.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const s = segs[mid]!
      if (moment < s.startSec) hi = mid - 1
      else if (moment >= s.endSec) lo = mid + 1
      else return s.id
    }
    return null
  }).value
  const bytes = session.modelBytes.value
  const cuts = session.cuts.value
  /** nothing of it is heard any more, but for a breath */
  const isOut = (s: CaptionSegment): boolean => cuts.reduce((n, c) => n + Math.max(0, Math.min(c.end, s.endSec) - Math.max(c.start, s.startSec)), 0) > (s.endSec - s.startSec) * 0.85
  if (work) {
    return (
      <div class="working" role="status">
        <p>{work.step === 'download' ? 'Downloading the speech model…' : 'Listening to your recording…'}</p>
        <div class="bar"><i style={{ '--part': work.fraction }} /></div>
        <p class="fine">{work.step === 'download' ? 'Only this once. Afterwards it works offline.' : 'You can keep editing.'}</p>
      </div>
    )
  }
  if (!micAudio && !systemAudio) return <p class="nothing">This recording has no sound to make captions from.</p>
  if (!captions || captions.segments.length === 0) {
    return (
      <Group>
        <p>Turn what you say into captions. This happens on your computer; nothing is uploaded.</p>
        <Language />
        <button type="button" class="button primary wide" onClick={() => void session.makeCaptions()}><Icon name="captions" />Make captions</button>
        {bytes > 0 && <p class="fine">The first time, this downloads a speech model of {Math.round(bytes / 1e6)} MB.</p>}
      </Group>
    )
  }
  const set = (change: Partial<typeof captions>, key: string | null = null): void => session.edit((p) => ({ ...p, captions: { ...p.captions!, ...change } }), key)
  return (
    <>
      <Group>
        <Switch on={captions.enabled} label="Show captions" hint="Also saved as a subtitle file" onChange={(enabled) => set({ enabled })} />
        <Slider label="Size" value={captions.size ?? 1} min={0.6} max={1.8} step={0.05} normal={1} onChange={(size) => set({ size }, 'captions')} />
      </Group>
      <Group title="Text">
        <div class="caption-list">
          {captions.segments.map((s) => <CaptionRow key={s.id} session={session} segment={s} active={s.id === active} out={isOut(s)} />)}
        </div>
        <Replace session={session} />
        <Language />
        <button type="button" class="button wide" title="Replaces the text above" onClick={() => void session.makeCaptions()}><Icon name="refresh" />Listen again</button>
      </Group>
    </>
  )
}

const PANEL: Record<Panel, (p: P) => ComponentChildren> = { ask: Ask, cuts: Cuts, look: Look, zoom: Zoom, cursor: Pointer, camera: Camera, text: TextsAndMarks, top: OnTop, hide: Hide, captions: Captions, chapters: Chapters, audio: Sound }

export function Inspector({ session }: P) {
  const now = session.panel.value
  const Content = PANEL[now]
  const { name, title = name } = TABS.find((t) => t.id === now)!
  const move = (e: KeyboardEvent): void => {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const next = TABS[(TABS.findIndex((t) => t.id === now) + by + TABS.length) % TABS.length]!
    session.panel.value = next.id
    document.getElementById(`tab-${next.id}`)?.focus()
  }
  return (
    <aside class="inspector">
      <div class="panel" role="tabpanel" aria-labelledby={`tab-${now}`} key={now}>
        <h2>{title}</h2>
        <Content session={session} />
      </div>
      <div class="tabs" role="tablist" aria-orientation="vertical" onKeyDown={move}>
        {TAB_GROUPS.map((group) => (
          <div key={group[0]!.id} role="presentation">
            {group.map((t) => (
              <button
                type="button" key={t.id} id={`tab-${t.id}`} title={t.title} role="tab" aria-selected={t.id === now} tabIndex={t.id === now ? 0 : -1}
                onClick={() => (session.panel.value = t.id)}
              >
                <Icon name={t.icon} size={17} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </aside>
  )
}
