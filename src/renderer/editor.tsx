import { useComputed } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { SHORTEST_SHORT_SEC } from '../shared/edit/short'
import { MIN_SPEED_SEC, rateFor } from '../shared/edit/speeds'
import { clock } from '../shared/edit/timeAxis'
import { VIEWS } from '../shared/recording/types'
import { wallpaperCss, wallpaperOf } from '../shared/render/wallpapers'
import type { EditorSession } from './editorSession'
import { Inspector } from './inspector'
import { PlaceFrame } from './hide'
import { TopFrame } from './onTop'
import { createPreviewPlayer } from './player'
import { shortcutsOpen } from './shortcuts'
import { api, exportOpen, messageOf, toast } from './store'
import { TextFrame } from './textsAndMarks'
import { Timeline } from './timeline'
import { Icon, IconButton } from './ui'

const FRAME_SEC = 1 / 30

export const togglePlay = (s: EditorSession): void => {
  const player = s.player.value
  if (s.playing.value) player?.pause()
  else void player?.play()
}

/** What Delete does depends on what is chosen. */
export function removeSelected(s: EditorSession): void {
  const chosen = s.selection.value
  if (chosen?.kind === 'zoom' && s.selectedZoom.value) s.deleteZoom(s.selectedZoom.value)
  if (chosen?.kind === 'range') s.cutOut(chosen.range)
  if (chosen?.kind === 'overlay' && s.selectedOverlay.value) s.deleteOverlay(s.selectedOverlay.value)
  if (chosen?.kind === 'hidden' && s.selectedHidden.value) s.deleteHidden(s.selectedHidden.value)
  if (chosen?.kind === 'text' && s.selectedText.value) s.deleteText(s.selectedText.value)
  if (chosen?.kind === 'mark' && s.selectedMark.value) s.deleteMark(s.selectedMark.value)
  if (chosen?.kind === 'speed' && s.selectedSpeed.value) s.setSpeed(s.selectedSpeed.value, null)
  if (chosen?.kind === 'view' && s.selectedView.value?.own) s.changeView(s.selectedView.value, null)
}

function useShortcuts(s: EditorSession): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const at = e.target as HTMLElement
      if (document.querySelector('dialog[open]')) return
      if (at.matches('input:not([type=range]):not([type=checkbox]), textarea')) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      const step = (by: number): void => {
        s.player.value?.pause()
        s.player.value?.seek(s.time.value.t + by)
      }
      if (mod && key === 'z') e.shiftKey ? s.redo() : s.undo()
      else if (mod && key === 'y') s.redo()
      else if (mod && key === 'e') exportOpen.value = true
      else if (mod || e.altKey) return
      // a button reached with the keyboard is pressed by Space, as everywhere
      else if (key === ' ' && !at.matches('button:focus-visible, input[type=checkbox]:focus-visible')) togglePlay(s)
      else if ((key === 'arrowleft' || key === 'arrowright') && !at.matches('input[type=range]')) {
        step((key === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 1 : FRAME_SEC))
      } else if (key === 'home') step(-Infinity)
      else if (key === 'end') step(1e9)
      else if (key === 'z') s.addZoom(s.time.value.moment)
      else if (key === 'x') s.beginCut()
      else if (key === '?') shortcutsOpen.value = true
      else if (key === 'c') s.addChapter()
      else if (key === 'm') s.beginComment()
      else if (key === 'h') s.beginHiding()
      else if (key === 't') s.addText()
      else if (s.views.value && (key === '1' || key === '2' || key === '3')) s.chooseView(VIEWS[Number(key) - 1]!)
      else if (key === 'delete' || key === 'backspace') removeSelected(s)
      else if (key === 'escape') s.drawing.value ? (s.toDraw.value = null) : (s.selection.value = null)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [s])
}

/** The finished video, played live. */
function Preview({ session }: { session: EditorSession }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const ready = session.player.value !== null
  useEffect(() => {
    let gone = false
    const initialProject = session.project.value
    createPreviewPlayer({
      canvas: canvas.current!,
      load: session.load,
      project: initialProject,
      onTime: (t) => (session.time.value = t),
      onPlayingChange: (p) => {
        session.playing.value = p
        api.previewPlaying(p)
      },
      onPeaks: (track, values, perSec) => (session.peaks.value = { ...session.peaks.value, [track]: values, perSec }),
      voice: (wish) => api.voice(session.dir, wish),
      onVoice: (state) => (session.voice.value = state),
      onError: (m) => toast('error', m)
    }).then(
      (player) => {
        if (gone) return player.destroy() // left before it was ready
        if (session.project.value !== initialProject) player.setProject(session.project.value) // it may have been edited while loading
        session.player.value = player
      },
      (e: unknown) => !gone && setProblem(messageOf(e))
    )
    return () => {
      gone = true
    }
  }, [session])
  const { background } = session.project.value
  const light =
    background.backdrop === 'wallpaper' || !background.backdrop ? wallpaperCss(wallpaperOf(background.wallpaper))
    : background.backdrop === 'blur' || background.backdrop === 'image' ? 'none'
    : background.color
  return (
    <div class="preview">
      <div class="preview-light" style={{ background: light }} aria-hidden="true" />
      <canvas
        ref={canvas} class="preview-picture" data-ready={ready} role="img" aria-label="Preview of the finished video"
        onClick={() => togglePlay(session)}
      />
      {ready && <TopFrame session={session} canvas={canvas} />}
      {ready && <TextFrame session={session} canvas={canvas} />}
      {ready && <PlaceFrame session={session} canvas={canvas} />}
      {!ready && !problem && <p class="preview-note">Opening…</p>}
      {problem && <p class="preview-note"><Icon name="alert" /> {problem}</p>}
    </div>
  )
}

const Timecode = ({ session }: { session: EditorSession }) => {
  // Only re-render when the displayed 0.1 s text changes, instead of 60-144 times per second
  const shown = useComputed(() => clock(session.time.value.t, 1)).value
  const total = useComputed(() => clock(session.finishedDuration.value, 1)).value
  return (
    <div class="timecode tabular" aria-label="Position in the finished video">
      <b>{shown}</b>
      <span>{total}</span>
    </div>
  )
}

function Transport({ session }: { session: EditorSession }) {
  const playing = session.playing.value
  const chosen = session.selection.value
  const cut = session.cuts.value.reduce((a, c) => a + c.end - c.start, 0)
  const faster = session.duration - session.finishedDuration.value - cut
  return (
    <div class="transport">
      <div class="transport-side">
        {/* a marked part has more buttons of its own */}
        {chosen?.kind !== 'range' && (
          <button type="button" class="tool" title="Mark a part at the playhead to cut out (X). Or drag over the sound below." onClick={() => session.beginCut()}>
            <Icon name="scissors" />Cut
          </button>
        )}
        {chosen?.kind !== 'range' && (
          <button type="button" class="tool" title="Add a zoom at the playhead (Z)" onClick={() => session.addZoom(session.time.value.moment)}>
            <Icon name="zoom" />Add zoom
          </button>
        )}
        {chosen?.kind !== 'range' && (
          <button type="button" class="tool" title="Make a place of the screen unreadable (H)" aria-pressed={session.drawing.value === 'hide'} onClick={() => session.beginHiding()}>
            <Icon name="hide" />Hide
          </button>
        )}
        {chosen?.kind !== 'range' && (
          <button type="button" class="tool" title="Write something on the video (T)" onClick={() => session.addText()}>
            <Icon name="text" />Text
          </button>
        )}
        {chosen?.kind === 'range' && (
          <button type="button" class="tool strong" title="Cut out the marked part (Delete)" onClick={() => session.cutOut(chosen.range)}>
            <Icon name="scissors" />Cut out {clock(chosen.range.end - chosen.range.start, 1)}
          </button>
        )}
        {chosen?.kind === 'range' && chosen.range.end - chosen.range.start >= MIN_SPEED_SEC && (
          <button type="button" class="tool" title="Let the marked part go by faster, without sound" onClick={() => { session.setSpeed(chosen.range, rateFor(chosen.range.end - chosen.range.start)); session.panel.value = 'cuts' }}>
            <Icon name="faster" />Speed up
          </button>
        )}
        {chosen?.kind === 'range' && chosen.range.end - chosen.range.start >= SHORTEST_SHORT_SEC && (
          <button type="button" class="tool" title="A vertical video of its own out of the marked part; this one stays as it is" disabled={session.looking.value === 'short'} onClick={() => void session.makeShort(chosen.range)}>
            <Icon name="export" />Make a short
          </button>
        )}
        <button type="button" class="tool" title="Write down what should change here, for the AI to do later (M)" onClick={() => session.beginComment()}>
          <Icon name="comment" />Comment
        </button>
        {chosen?.kind === 'range' && <IconButton icon="x" label="Cancel (Esc)" onClick={() => (session.selection.value = null)} />}
        {session.selectedHidden.value && (
          <button type="button" class="tool" title="Show this place again (Delete)" onClick={() => removeSelected(session)}>
            <Icon name="trash" />Show again
          </button>
        )}
        {session.selectedSpeed.value && (
          <button type="button" class="tool" title="As it was recorded, with sound (Delete)" onClick={() => removeSelected(session)}>
            <Icon name="restore" />Normal speed
          </button>
        )}
        {chosen?.kind === 'cut' && (
          <button type="button" class="tool strong" onClick={() => session.bringBack(chosen.range)}>
            <Icon name="restore" />Bring back {clock(chosen.range.end - chosen.range.start, 1)}
          </button>
        )}
        {session.selectedZoom.value && (
          <button type="button" class="tool" title="Remove this zoom (Delete)" onClick={() => removeSelected(session)}>
            <Icon name="trash" />Remove
          </button>
        )}
        {(session.selectedOverlay.value || session.selectedText.value || session.selectedMark.value) && (
          <button type="button" class="tool" title="Take it off the video (Delete)" onClick={() => removeSelected(session)}>
            <Icon name="trash" />Remove
          </button>
        )}
      </div>
      <div class="transport-middle">
        <IconButton icon="toStart" label="Back to the start (Home)" onClick={() => session.player.value?.seek(0)} />
        <button type="button" class="play" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'} disabled={!session.player.value} onClick={() => togglePlay(session)}>
          <Icon name={playing ? 'pause' : 'play'} size={20} />
        </button>
        <Timecode session={session} />
      </div>
      <div class="transport-side end">
        {chosen?.kind !== 'range' && cut >= 0.5 && <button type="button" class="saved tabular" title="See what is cut out, and change it" onClick={() => (session.panel.value = 'cuts')}><Icon name="scissors" size={14} />{clock(cut)} cut out</button>}
        {chosen?.kind !== 'range' && faster >= 0.5 && <button type="button" class="saved tabular" title="Saved by what goes by faster" onClick={() => (session.panel.value = 'cuts')}><Icon name="faster" size={14} />{clock(faster)} faster</button>}
      </div>
    </div>
  )
}

export function Editor({ session }: { session: EditorSession }) {
  useShortcuts(session)
  return (
    <main class="editor">
      <Preview session={session} />
      <Inspector session={session} />
      <Transport session={session} />
      <Timeline session={session} />
    </main>
  )
}
