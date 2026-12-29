import { useEffect, useState } from 'preact/hooks'
import { clock, roughly } from '../shared/edit/timeAxis'
import { videoBitrate, videoSizes } from '../shared/render/scenePlan'
import { copyChapters } from './chaptersPanel'
import type { EditorSession } from './editorSession'
import { api, editor, exporting, exportOpen, exportPicture, failed, settings, startExport, type ExportState } from './store'
import { Brackets, Dialog, Icon, IconButton, Segmented, Switch } from './ui'

const megabytes = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`)
const nameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

function Choose({ session }: { session: EditorSession }) {
  const { screen } = session.meta.manifest
  const project = session.project.value
  const sizes = videoSizes(screen, project.aspect)
  const [short, setShort] = useState<number>(1080)
  const [fps, setFps] = useState<number>(60)
  const [steady, setSteady] = useState(false)
  const size = sizes.find((s) => s.short === short) ?? sizes[sizes.length - 1]!
  const { duration } = session.time.value
  useEffect(() => {
    // only saves time; if it fails, the export itself reports what is wrong
    void session.flush().then(() => api.prepareExport(session.dir, { size: size.short, fps })).catch(() => undefined)
  }, [size.short, fps, project.aspect])
  return (
    <>
      <div class="field">
        <h3>Size</h3>
        <Segmented label="Size" value={size.short as number} onChange={(v) => setShort(v)} options={sizes.map((s) => ({ value: s.short, label: s.label, title: `${s.width} × ${s.height}` }))} />
      </div>
      <div class="field">
        <h3>Frame rate</h3>
        <Segmented label="Frames per second" value={fps as number} onChange={(v) => setFps(v)} options={[{ value: 60, label: '60 fps', title: 'Smoothest' }, { value: 30, label: '30 fps', title: 'Smaller file, faster to make' }]} />
      </div>
      <Switch on={steady} label="For another editing program" hint="A constant frame rate, so that sound and picture stay together there" onChange={setSteady} />
      <p class="export-facts tabular">
        {clock(duration)} · {size.width} × {size.height} · up to {megabytes((videoBitrate(size.width, size.height, fps) * duration) / 8)}
      </p>
      <button type="button" class="link save-picture" disabled={session.looking.value === 'picture'} title="For a thumbnail or a post, as large as the video" onClick={() => void session.savePicture()}>
        <Icon name="look" />{session.looking.value === 'picture' ? 'Saving the picture…' : `Only save a picture of ${clock(session.time.value.t, 1)}`}
      </button>
      <footer>
        <span class="export-folder">
          <small>Saves to <button type="button" class="link" onClick={() => void api.pickExportsFolder().then((s) => (settings.value = s), failed('Could not change the folder.'))}>Change</button></small>
          <span class="path" title={settings.value?.exportsFolder}>{settings.value?.exportsFolder}</span>
        </span>
        <button type="button" class="button primary big" autofocus onClick={() => void startExport(session, { size: size.short, fps, steady })}>
          <Icon name="export" />Export video
        </button>
      </footer>
    </>
  )
}

function Working({ x }: { x: ExportState }) {
  const part = x.total > 0 ? x.done / x.total : 0
  const elapsed = (Date.now() - x.startedAt) / 1000
  const left = elapsed > 4 && part > 0.02 ? roughly((elapsed / part) * (1 - part)) : null
  return (
    <>
      <div class="export-picture">
        {exportPicture.value ? <img src={exportPicture.value} alt="" /> : <span />}
        <Brackets />
      </div>
      <div class="export-count" role="progressbar" aria-valuenow={Math.floor(part * 100)} aria-valuemin={0} aria-valuemax={100}>{Math.floor(part * 100)}<small>%</small></div>
      <div class="bar"><i style={{ '--part': part }} /></div>
      <footer>
        <span class="path">{part >= 1 ? 'Adding the sound…' : left ? `About ${left} left` : 'Starting…'}</span>
        <button type="button" class="button" onClick={() => void api.cancelExport().catch(failed('Could not cancel.'))}>Cancel</button>
        <button type="button" class="button" onClick={() => (exportOpen.value = false)}>Keep editing</button>
      </footer>
    </>
  )
}

function Done({ x }: { x: ExportState }) {
  const { outPath, srtPath, bytes, chapters } = x.result!
  const again = (): void => {
    exporting.value = null
  }
  return (
    <>
      <div
        class="export-picture done" draggable title="Drag the video into another program"
        onDragStart={(e) => {
          e.preventDefault()
          api.dragFile(outPath)
        }}
      >
        {exportPicture.value ? <img src={exportPicture.value} alt="" draggable={false} /> : <span />}
        <button type="button" class="play" aria-label="Play the video" onClick={() => void api.playFile(outPath).catch(failed('Could not play the video.'))}><Icon name="play" size={22} /></button>
      </div>
      <p class="export-name"><Icon name="check" /><b title={outPath}>{nameOf(outPath)}</b><span class="tabular">{megabytes(bytes)}</span></p>
      <p class="fine">Drag the picture straight into your browser or a folder.{srtPath ? ' The subtitles are saved next to the video.' : ''}</p>
      <footer>
        {editor.value && <button type="button" class="button quiet" onClick={again}>Export again</button>}
        {chapters && <button type="button" class="button" title={chapters} onClick={() => copyChapters(chapters)}><Icon name="copy" />Copy chapters</button>}
        <button type="button" class="button primary" autofocus onClick={() => void api.revealInFolder(outPath).catch(failed('Could not open the folder.'))}><Icon name="folder" />Show in folder</button>
      </footer>
    </>
  )
}

export function ExportDialog() {
  const x = exporting.value
  const session = editor.value
  const close = (): void => {
    exportOpen.value = false
  }
  // an answer that has been read does not come back the next time
  useEffect(() => () => {
    if (exporting.value && exporting.value.status !== 'working') exporting.value = null
  }, [])
  const title = !x ? 'Export' : x.status === 'working' ? `Exporting “${x.title}”` : x.status === 'done' ? 'Your video is ready' : 'The export did not work'
  return (
    <Dialog label="Export" class="export" onClose={close}>
      <header>
        <h2>{title}</h2>
        <IconButton icon="x" label="Close" onClick={close} />
      </header>
      {!x && session && <Choose session={session} />}
      {x?.status === 'working' && <Working x={x} />}
      {x?.status === 'done' && <Done x={x} />}
      {x?.status === 'error' && (
        <>
          <p>{x.error}</p>
          <footer><button type="button" class="button primary" onClick={() => (exporting.value = null)}>Try again</button></footer>
        </>
      )}
    </Dialog>
  )
}
