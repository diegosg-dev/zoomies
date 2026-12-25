import { useEffect, useRef, useState } from 'preact/hooks'
import { sameStyle, styleOf } from '../shared/recording/styles'
import type { EditorSession } from './editorSession'
import { api, failed, settings, toast } from './store'
import { Group, Icon, IconButton } from './ui'

/** The look of this video kept under a name, for others. */
export function SavedStyles({ session }: { session: EditorSession }) {
  const [name, setName] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.focus(), [name === null])
  const { styles = [], usualStyle = null } = settings.value ?? {}
  const now = styleOf(session.project.value)
  const save = async (): Promise<void> => {
    const wanted = name?.trim()
    if (!wanted) return
    try {
      await session.flush()
      settings.value = await api.saveStyle(session.dir, wanted)
      setName(null)
    } catch (e) {
      failed('Could not save the style.')(e)
    }
  }
  const usual = async (n: string | null): Promise<void> => {
    try {
      settings.value = await api.setUsualStyle(n)
      toast('info', n ? `New recordings will look like “${n}”.` : 'New recordings will look the way Zoomies makes them.')
    } catch (e) {
      failed('Could not save this setting.')(e)
    }
  }
  return (
    <Group title="Saved styles">
      {styles.length === 0 && <p class="fine">Keep shape, background, zoom movement, pointer, camera and volume of this video, and use them for others.</p>}
      {styles.map((s) => (
        <div class="style-row" key={s.name}>
          <button type="button" class="style-name" aria-pressed={sameStyle(s.parts, now)} title="Use it for this video" onClick={() => void session.useStyle(s.name)}>{s.name}</button>
          <button
            type="button" class="style-usual" aria-pressed={usualStyle === s.name} title={usualStyle === s.name ? 'New recordings look like this. Click to stop that.' : 'Use it for new recordings'}
            onClick={() => void usual(usualStyle === s.name ? null : s.name)}
          >
            {usualStyle === s.name ? 'Usual' : 'Make usual'}
          </button>
          <IconButton icon="trash" label={`Delete the style ${s.name}`} onClick={() => void api.removeStyle(s.name).then((v) => (settings.value = v), failed('Could not delete the style.'))} />
        </div>
      ))}
      {name === null ? (
        <button type="button" class="button wide" onClick={() => setName('')}><Icon name="plus" />Save this look</button>
      ) : (
        <form class="style-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <input
            ref={field} value={name} maxLength={60} placeholder="Name of the style" aria-label="Name of the style"
            onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setName(null); e.stopPropagation() } }}
          />
          <button type="submit" class="button primary" disabled={!name.trim()}>{styles.some((s) => s.name === name.trim()) ? 'Replace' : 'Save'}</button>
        </form>
      )}
    </Group>
  )
}
