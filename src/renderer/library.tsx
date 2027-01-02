import { signal } from '@preact/signals'
import { useState } from 'preact/hooks'
import { clock } from '../shared/edit/timeAxis'
import type { LibraryItem, RecordingInfo } from '../shared/ipc'
import { api, dateOf, dayOf, failed, importing, importVideo, library, openEditor, opening, page, recoverable, refreshLibrary } from './store'
import { Dialog, Icon, IconButton, Popover, Segmented } from './ui'

function Card({ r, onDelete }: { r: LibraryItem; onDelete(): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const date = dateOf(r.manifest.createdAt)
  const name = r.title ?? date
  const rename = (): void => {
    const title = draft?.trim()
    setDraft(null)
    if (title && title !== name) void api.rename(r.dir, title).then(refreshLibrary, failed('Could not rename the recording.'))
  }
  const copy = (): void => void api.makeVersion(r.dir, `${name}, copy`).then(refreshLibrary, failed('Could not duplicate the recording.'))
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
            <h3><button type="button" title={name} onClick={() => void openEditor(r.dir)}>{name}</button></h3>
          )}
          <p>{r.exportedAt ? `Exported ${dayOf(r.exportedAt)}` : r.title ? date : `${r.manifest.screen.width} × ${r.manifest.screen.height}`}</p>
        </div>
        <Popover
          align="right" class="menu"
          button={(open, toggle) => <IconButton icon="more" label="More" aria-expanded={open} onClick={toggle} />}
        >
          {(close) => (
            <>
              <button type="button" class="menu-item" onClick={() => { close(); setDraft(name) }}><Icon name="pencil" />Rename</button>
              <button type="button" class="menu-item" title="The same recording with the same edits once more, to try something else with it" onClick={() => { close(); copy() }}><Icon name="copy" />Duplicate</button>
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

/** A video from a phone, a meeting or another recorder. */
export const ImportButton = ({ forVoiceover = false }: { forVoiceover?: boolean }) => (importing.value === null
  ? <button type="button" class="button" title={forVoiceover ? 'Open a copy of a finished video to add a voiceover' : 'Edit a video that was made somewhere else. Zoomies keeps a copy; your file stays as it is.'} onClick={() => void importVideo(forVoiceover)}><Icon name="plus" />Import a video</button>
  : <button type="button" class="button tabular" title="Stop importing" onClick={() => void api.stopImport()}><Icon name="x" />Importing, {Math.floor(importing.value * 100)}%</button>)

type Show = 'all' | 'open' | 'exported'
/** stays while a recording is looked at in between */
const show = signal<Show>('all')
const find = signal('')
/** fewer than this are seen at a glance */
const MANY = 8

const bin = api.platform === 'win32' ? 'Recycle Bin' : 'trash'

export function Library() {
  const [deleting, setDeleting] = useState<LibraryItem | null>(null)
  const items = library.value
  if (!items) return null
  const empty = items.length === 0 && recoverable.value.length === 0
  const wanted = items.length > MANY ? find.value.trim().toLowerCase() : ''
  const shown = items.filter((r) =>
    (show.value === 'all' || (r.exportedAt !== null) === (show.value === 'exported')) && `${r.title ?? ''} ${dateOf(r.manifest.createdAt)}`.toLowerCase().includes(wanted))
  const remove = (): void => {
    const { dir } = deleting!
    setDeleting(null)
    void api.trash(dir).then(refreshLibrary, failed('Could not delete the recording.'))
  }
  return (
    <section class="library">
      <header class="page-head">
        <h1>Recorded</h1>
        {items.length > MANY && (
          <input
            type="search" class="page-search" placeholder="Search" aria-label="Search your recordings" value={find.value} onInput={(e) => (find.value = e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') find.value = '' }}
          />
        )}
        <ImportButton />
        {items.length > 0 && (
          <Segmented
            label="Which recordings" value={show.value} onChange={(v) => (show.value = v)}
            options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Not exported' }, { value: 'exported', label: 'Exported' }]}
          />
        )}
      </header>
      {empty && (
        <div class="page-empty">
          <p>What you record is here afterwards, with the pauses cut and the zooms in place.</p>
          <button type="button" class="button" onClick={() => (page.value = 'record')}>Go to Record</button>
        </div>
      )}
      {recoverable.value.map((r) => <Broken key={r.dir} r={r} />)}
      <div class="cards">{shown.map((r) => <Card key={r.dir} r={r} onDelete={() => setDeleting(r)} />)}</div>
      {!empty && shown.length === 0 && <p class="page-none">{wanted ? `Nothing found for “${find.value.trim()}”.` : show.value === 'exported' ? 'Nothing has been exported yet.' : 'Everything is exported.'}</p>}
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
