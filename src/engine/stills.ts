import { makeTimelineMap } from '../shared/audio/silence'
import type { StillsRequest } from '../shared/engineApi'
import { cameraStart } from '../shared/recording/types'
import { loadBackdrop } from '../shared/render/backdropImage'
import { browserKit } from '../shared/render/browserKit'
import { loadCaptionFont } from '../shared/render/captionFont'
import { hiddenAt, hiding } from '../shared/render/hide'
import { drawScene, type SceneKit } from '../shared/render/scene'
import { planScene, sceneAt } from '../shared/render/scenePlan'
import { openOverlays, type OpenOverlays } from './overlays'
import { follow, openSource, type Source } from './render'

/** black between the pictures of a sheet */
const GAP = 4

const jpeg = async (canvas: OffscreenCanvas, quality = 0.85): Promise<Uint8Array> =>
  new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer())

/** Single pictures of a video, drawn by the same code as the export. */
export async function stills(req: StillsRequest): Promise<Uint8Array[]> {
  await loadCaptionFont()
  const { meta, media, out, raw } = req
  const { project, manifest } = meta
  const opened: Source[] = []
  let kit: SceneKit | null = null
  let onTop: OpenOverlays | null = null
  const open = async (url: string): Promise<Source> => {
    const source = await openSource(url, req.software)
    opened.push(source)
    return source
  }
  try {
    const screen = await open(media.video)
    const webcam = !raw && media.webcam && project.webcamBubble?.enabled !== false ? await open(media.webcam) : null
    const { image, backdrop } = project.background
    const picture = image && backdrop === 'image' ? await loadBackdrop(media.folder, image) : null
    const timeline = req.cuts.length + req.speeds.length > 0 ? makeTimelineMap(req.cuts, manifest.durationSec, req.speeds) : null
    const plan = planScene(meta, { out, aspect: req.aspect, webcam, timeline })
    onTop = raw ? null : await openOverlays(plan, media.folder, req.software)
    kit = browserKit(req.software)
    const canvas = new OffscreenCanvas(out.width, out.height)
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('canvas is not available')
    const rows = req.columns ? Math.ceil(req.at.length / req.columns) : 0
    const sheet = req.columns ? new OffscreenCanvas(req.columns * (out.width + GAP) - GAP, rows * (out.height + GAP) - GAP) : null
    const onSheet = sheet?.getContext('2d', { alpha: false })
    // a little later, so that rounding cannot select the picture before
    const screenFrames = follow(screen, req.at.map((t) => t + 0.004), false, 's')
    const webcamFrames = webcam ? follow(webcam, req.at.map((t) => Math.max(0, t + 0.004 - cameraStart(manifest, project))), !kit.optics, 'w') : null
    const tops = onTop?.read(req.at) ?? null
    const made: Uint8Array[] = []
    try {
      for (const [i, t] of req.at.entries()) {
        await Promise.all([screenFrames.next(), webcamFrames?.next(), tops?.next(t)])
        if (!screenFrames.ready()) throw new Error('the recorded video has no picture there')
        // whoever asked for the bare recording may be another program: what is hidden stays hidden
        if (raw) hiding(kit, screenFrames.picture, manifest.screen, hiddenAt(project.hidden, t)).draw(ctx, 0, 0, screen.width, screen.height, 0, 0, out.width, out.height)
        else drawScene(ctx, kit, sceneAt(plan, t, screenFrames.picture, webcamFrames?.ready() ? webcamFrames.picture : null, picture, tops?.picture))
        if (onSheet) {
          const x = (i % req.columns!) * (out.width + GAP)
          const y = Math.floor(i / req.columns!) * (out.height + GAP)
          onSheet.drawImage(canvas, x, y)
          onSheet.fillStyle = '#000'
          onSheet.fillRect(x, y, 26, 26)
          onSheet.fillStyle = '#fff'
          onSheet.font = 'bold 18px sans-serif'
          onSheet.textAlign = 'center'
          onSheet.textBaseline = 'middle'
          onSheet.fillText(String(i + 1), x + 13, y + 14)
        } else made.push(await jpeg(canvas, req.best ? 0.95 : undefined))
      }
      if (sheet) made.push(await jpeg(sheet))
    } finally {
      await Promise.all([screenFrames.close(), webcamFrames?.close(), tops?.close()])
    }
    return made
  } finally {
    kit?.dispose()
    onTop?.dispose()
    for (const s of opened) s.dispose()
  }
}
