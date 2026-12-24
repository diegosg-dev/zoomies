import { AIM_KEYS, COUNTDOWNS, VIEW_KEYS, ZOOM_KEYS, ZOOM_SHORTCUT } from '../shared/ipc'
import { api, failed, remember, settings } from './store'
import { Dialog, IconButton, Keys, Segmented, Switch } from './ui'

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl+Shift+X', 'Stop recording, from anywhere'],
  [AIM_KEYS, 'Hold while recording or live: wheel, drag or click to zoom'],
  [ZOOM_SHORTCUT, 'While recording or live: zoom in at the pointer, and out again'],
  [ZOOM_KEYS.closer, 'The same, closer; with Down wider'],
  [ZOOM_KEYS.stay, 'The zoom stays where it is, or follows the mouse again'],
  [VIEW_KEYS.face, 'While recording with the camera: more of your face; with Right more of the screen'],
  ['Space', 'Play or pause'],
  ['←+→', 'One frame back or on; with Shift one second'],
  ['Z', 'Add a zoom at the playhead'],
  ['1', 'Your face from the playhead on; 2 for both, 3 for the screen'],
  ['Delete', 'Remove the chosen zoom, or cut out the marked part'],
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z', 'Redo'],
  ['Ctrl+E', 'Export']
]

export function SettingsDialog({ onClose }: { onClose(): void }) {
  const s = settings.value
  if (!s) return null
  return (
    <Dialog label="Settings" class="settings" onClose={onClose}>
      <header>
        <h2>Settings</h2>
        <IconButton icon="x" label="Close" onClick={onClose} />
      </header>
      <div class="field">
        <h3>Countdown before recording</h3>
        <Segmented
          label="Countdown" value={s.countdown} onChange={(countdown) => remember({ countdown })}
          options={COUNTDOWNS.map((c) => ({ value: c, label: c ? `${c} seconds` : 'Off' }))}
        />
      </div>
      <div class="field">
        <h3>Recording with the camera</h3>
        <Switch
          on={s.autoViews} label="Change between face and screen" hint="Your face while the screen stands still, the screen once something happens"
          onChange={(autoViews) => remember({ autoViews })}
        />
      </div>
      <div class="field">
        <h3>Finished videos go to</h3>
        <div class="path-row">
          <span title={s.exportsFolder}>{s.exportsFolder}</span>
          <button type="button" class="button" onClick={() => void api.pickExportsFolder().then((n) => (settings.value = n), failed('Could not change the folder.'))}>Change</button>
        </div>
      </div>
      <div class="field">
        <h3>Shortcuts</h3>
        <dl class="shortcuts">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys}><dt>{what}</dt><dd><Keys keys={keys} /></dd></div>
          ))}
        </dl>
      </div>
      <p class="fine">Zoomies {api.version}. Recordings never leave this computer, and which keys you press is never saved.</p>
    </Dialog>
  )
}
