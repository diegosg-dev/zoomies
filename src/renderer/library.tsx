import { useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import type { LibraryItem, RecordingInfo } from '../shared/ipc'
import { api, dateOf, failed, library, openEditor, opening, recoverable, refreshLibrary } from './store'
import { Dialog, Icon, IconButton, Popover } from './ui'

function Card({ r, onDelete }: { r: LibraryItem; onDelete(): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const date = dateOf(r.manifest.createdAt)
  const name = r.title ?? date
  const rename = (): void => {
    const title = draft?.trim()
    setDraft(null)
    if (title && title !== name) void api.rename(r.dir, title).then(refreshLibrary, failed('Could not rename the recording.'))
  }
  return (
    <article class="card" data-busy={opening.value === r.dir}>
      <button type="button" class="poster" aria-label={`Open ${name}`} onClick={() => void openEditor(r.dir)}>
        {r.poster ? <img src={r.poster} alt="" loading="lazy" /> : <Icon name="play" size={24} />}
        <span class="length tabular">{clock(r.videoSec ?? r.manifest.durationSec)}</span>
      </button>
      <div class="card-foot">
        <div class="card-text">
          {draft !== null ? (
            <input
              class="rename" value={draft} aria-label="New name" maxLength={120} ref={(el) => { if (el && document.activeElement !== el) el.select() }}
              onInput={(e) => setDraft(e.currentTarget.value)} onBlur={rename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename()
                if (e.key === 'Escape') setDraft(null)
              }}
            />
          ) : (
            <h3 title={name}>{name}</h3>
          )}
          <p>{r.title ? date : `${r.manifest.screen.width} × ${r.manifest.screen.height}`}</p>
        </div>
        <Popover
          align="right" class="menu"
          button={(open, toggle) => <IconButton icon="more" label="More" aria-expanded={open} onClick={toggle} />}
        >
          {(close) => (
            <>
              <button type="button" class="menu-item" onClick={() => { close(); setDraft(name) }}><Icon name="pencil" />Rename</button>
              <button type="button" class="menu-item" onClick={() => { close(); void api.openRecordingFolder(r.dir) }}><Icon name="folder" />Show files</button>
              <button type="button" class="menu-item danger" onClick={() => { close(); onDelete() }}><Icon name="trash" />Delete</button>
            </>
          )}
        </Popover>
      </div>
    </article>
  )
}

function Broken({ r }: { r: RecordingInfo }) {
  const [busy, setBusy] = useState(false)
  const recover = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.recover(r.dir)
      await refreshLibrary()
      await openEditor(r.dir)
    } catch (e) {
      failed('')(e)
      setBusy(false)
    }
  }
  return (
    <div class="broken">
      <Icon name="alert" />
      <p>The recording from {dateOf(r.manifest.createdAt)} was interrupted.</p>
      <button type="button" class="button" disabled={busy} onClick={() => void recover()}>{busy ? 'Recovering…' : 'Recover it'}</button>
      <button type="button" class="link" disabled={busy} onClick={() => void api.trash(r.dir).then(refreshLibrary, failed('Could not delete it.'))}>Delete</button>
    </div>
  )
}

const bin = api.platform === 'win32' ? 'Recycle Bin' : 'trash'

export function Library() {
  const [deleting, setDeleting] = useState<LibraryItem | null>(null)
  const items = library.value
  if (!items || (items.length === 0 && recoverable.value.length === 0)) return null
  const remove = (): void => {
    const { dir } = deleting!
    setDeleting(null)
    void api.trash(dir).then(refreshLibrary, failed('Could not delete the recording.'))
  }
  return (
    <section class="library">
      <h2>Recordings</h2>
      {recoverable.value.map((r) => <Broken key={r.dir} r={r} />)}
      <div class="cards">{items.map((r) => <Card key={r.dir} r={r} onDelete={() => setDeleting(r)} />)}</div>
      {deleting && (
        <Dialog label="Delete recording" class="small" onClose={() => setDeleting(null)}>
          <h2>Delete “{deleting.title ?? dateOf(deleting.manifest.createdAt)}”?</h2>
          <p>The recording and its edits move to the {bin}. Videos you exported stay where they are.</p>
          <footer>
            <button type="button" class="button" autofocus onClick={() => setDeleting(null)}>Keep it</button>
            <button type="button" class="button danger" onClick={remove}>Delete</button>
          </footer>
        </Dialog>
      )}
    </section>
  )
}
