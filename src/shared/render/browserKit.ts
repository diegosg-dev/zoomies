import { Optics, type OpticsOptions } from './optics'
import { SceneKit } from './scene'

export interface BrowserKitOptions extends OpticsOptions {
  /** Cache bare background separately (helpful in the editor while dragging margin/corner sliders). */
  cacheBare?: boolean
}

/** Helper canvases for drawScene in a browser window. `plain`: leave the graphics card out of it. */
export const browserKit = (plain = false, opts?: BrowserKitOptions): SceneKit =>
  new SceneKit((w, h) => {
    const c = new OffscreenCanvas(w, h)
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('canvas is not available')
    return { ctx, image: c }
  }, plain ? null : Optics.create(opts), opts?.cacheBare ?? false)
