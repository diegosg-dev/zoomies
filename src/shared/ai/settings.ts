import { DEFAULT_WALLPAPER, NORMAL_STAY_SEC, type ProjectFile } from '../recording/types'

/** The settings as they are now, under the names that `edit` takes, so that what was read can be sent back. */
export function settingsOf(p: ProjectFile, camera: boolean): { look: object; behavior: object; captions?: object } {
  const { background: b, webcamBubble: w, motion = {}, cursor = {}, audio = {} } = p
  const backdrop = b.backdrop ?? 'wallpaper'
  return {
    look: {
      ...(p.title ? { title: p.title } : {}), aspect: p.aspect ?? '16:9', backdrop,
      ...(backdrop === 'wallpaper' ? { wallpaper: b.wallpaper ?? DEFAULT_WALLPAPER } : { color: b.color }),
      padding: b.paddingPx, corners: b.cornerRadiusPx,
      pointer: cursor.hidden !== true, pointer_size: cursor.size ?? 1, highlight_clicks: cursor.clicks !== false,
      ...(camera
        ? { camera: w?.enabled !== false, camera_size: w?.size ?? 1, camera_corner: w?.corner ?? 'br', camera_shape: w?.shape ?? 'rounded', camera_mirror: w?.mirror === true, camera_earlier: p.cameraEarlierSec ?? 0 }
        : {})
    },
    behavior: {
      cut_silences: p.cutSilences !== false, cut_repeats: p.cutRepeats !== false, auto_zoom: p.autoZoom !== false, ...(camera ? { auto_views: p.autoViews === true } : {}),
      zoom_strength: p.zoomStrength ?? 1, zoom_early: motion.leadSec ?? 0, zoom_stay: motion.staySec ?? NORMAL_STAY_SEC,
      speed: motion.speed ?? 'normal', motion_blur: motion.blur ?? 1, clean_voice: audio.clean !== false, even_voice: audio.even !== false, voice: audio.mic ?? 1, computer_sound: audio.system ?? 1
    },
    ...(p.captions ? { captions: { show: p.captions.enabled, size: p.captions.size ?? 1 } } : {})
  }
}
