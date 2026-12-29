import { signal } from '@preact/signals'
import { AIM_KEYS, MISTAKE_KEYS, TOPIC_KEYS, VIEW_KEYS, ZOOM_KEYS, ZOOM_SHORTCUT } from '../shared/ipc'
import { Dialog, IconButton, Keys } from './ui'

/** Everything that can be done from the keyboard: in the settings, and in the editor behind its question mark. */
export const RECORDING_SHORTCUTS: ReadonlyArray<[keys: string, what: string]> = [
  ['Ctrl+Shift+X', 'Stop recording, from anywhere'],
  [MISTAKE_KEYS.mistake, 'That went wrong: leaves out what you said last, so say it again'],
  [ZOOM_SHORTCUT, 'Zoom in at the pointer, and out again'],
  [ZOOM_KEYS.closer, 'Zoom closer'],
  [ZOOM_KEYS.wider, 'Zoom wider'],
  [ZOOM_KEYS.stay, 'Hold the zoom still, or follow the mouse again'],
  [AIM_KEYS, 'Hold, then wheel, drag or click to zoom'],
  [VIEW_KEYS.face, 'More of your face'],
  [VIEW_KEYS.screen, 'More of the screen'],
  [TOPIC_KEYS.next, 'Next topic'],
  [TOPIC_KEYS.back, 'Previous topic']
]
export const EDITOR_SHORTCUTS: ReadonlyArray<[keys: string, what: string]> = [
  ['Space', 'Play or pause'],
  ['←+→', 'One frame back or on; with Shift one second'],
  ['Home', 'Back to the start'],
  ['X', 'Mark a part to cut out; again to cut it'],
  ['Z', 'Add a zoom at the playhead'],
  ['H', 'Hide something private on the screen'],
  ['T', 'Write something on the video'],
  ['C', 'Begin a chapter at the playhead'],
  ['M', 'Write a comment for the AI at the playhead'],
  ['1', 'Your face from the playhead on; 2 for both, 3 for the screen'],
  ['Delete', 'Remove what is chosen, or cut out the marked part'],
  ['Esc', 'Choose nothing'],
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z', 'Redo'],
  ['Ctrl+E', 'Export'],
  ['?', 'Show this list']
]

export const shortcutsOpen = signal(false)

export const ShortcutsDialog = () => {
  if (!shortcutsOpen.value) return null
  const close = (): void => { shortcutsOpen.value = false }
  return (
    <Dialog label="Keyboard shortcuts" class="shortcuts" onClose={close}>
      <header>
        <h2>Keyboard shortcuts</h2>
        <IconButton icon="x" label="Close" onClick={close} />
      </header>
      <dl>{EDITOR_SHORTCUTS.map(([keys, what]) => <div key={keys}><dt>{what}</dt><dd><Keys keys={keys} /></dd></div>)}</dl>
    </Dialog>
  )
}
