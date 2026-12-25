import type { Rect } from '../recording/types'

/**
 * Enlarging and motion blur on the graphics card.
 *
 * A canvas can only stretch a picture, which makes text soft as soon as the
 * camera is close. This draws the visible part with a filter that looks at 16
 * recorded pixels for every pixel of the video and tightens edges without
 * adding halos. While the camera moves, every pixel is averaged along its own
 * way during the time a real shutter would be open.
 *
 * Where there is no graphics card, scene.ts does the same with an ordinary
 * canvas: the same blur in fewer steps, and plain stretching.
 */

/** A picture in a form the graphics card takes. */
export interface Texture {
  width: number
  height: number
  /** names the picture, so the same one is not sent twice; null = it may have changed */
  key: string | null
  send(take: (image: TexImageSource) => void): void
}

export interface Shot {
  /** part of the picture to show, in its pixels */
  view: Rect
  /** the same when the shutter opens and closes; equal to `view` when nothing moves */
  from: Rect
  to: Rect
  /** size to draw it in */
  width: number
  height: number
}

/** distance in pixels between two samples of the blur; closer ones cannot be told apart */
const STEP_PX = 1.5
const MAX_SAMPLES = 40
/** How much edges are tightened. Tuned on real text, see PROGRESS.md. */
export const SHARPNESS = 1.1

const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  at = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 size;
uniform vec4 view, opens, closes;
uniform float scale, lod, crispness;
uniform int samples;
in vec2 at;
out vec4 color;

vec3 plain(vec2 p) { return textureLod(picture, p / size, lod).rgb; }

// weights of four neighbours: x for a sharp curve through them, y for a soft average
vec2 weigh(float d) {
  float a = abs(d);
  float curve = a < 1.0 ? (1.5 * a - 2.5) * a * a + 1.0 : a < 2.0 ? ((-0.5 * a + 2.5) * a - 4.0) * a + 2.0 : 0.0;
  float broad = a < 1.0 ? (3.0 * a * a * a - 6.0 * a * a + 4.0) / 6.0 : a < 2.0 ? (2.0 - a) * (2.0 - a) * (2.0 - a) / 6.0 : 0.0;
  return vec2(curve, broad);
}

vec3 crisp(vec2 p) {
  vec2 base = floor(p - 0.5);
  vec2 f = p - 0.5 - base;
  vec3 curve = vec3(0.0), broad = vec3(0.0), low = vec3(1.0), high = vec3(0.0);
  ivec2 last = ivec2(size) - 1;
  for (int y = -1; y <= 2; y++) {
    vec2 wy = weigh(float(y) - f.y);
    for (int x = -1; x <= 2; x++) {
      vec2 w = weigh(float(x) - f.x) * wy;
      vec3 c = texelFetch(picture, clamp(ivec2(base) + ivec2(x, y), ivec2(0), last), 0).rgb;
      curve += c * w.x;
      broad += c * w.y;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
        low = min(low, c);
        high = max(high, c);
      }
    }
  }
  // never lighter or darker than the pixels around it, so no halos
  return clamp(curve + (curve - broad) * ${SHARPNESS.toFixed(2)}, low, high);
}

void main() {
  vec2 p = view.xy + at * view.zw;
  vec2 a = opens.xy + at * opens.zw;
  vec2 b = closes.xy + at * closes.zw;
  float way = distance(a, b) * scale;
  float moving = samples > 1 ? smoothstep(0.4, 2.5, way) : 0.0;
  vec3 still = vec3(0.0);
  if (moving < 1.0) {
    still = plain(p);
    if (crispness > 0.0) still = mix(still, crisp(p), crispness);
  }
  vec3 swept = vec3(0.0);
  if (moving > 0.0) {
    for (int i = 0; i < samples; i++) swept += plain(mix(a, b, (float(i) + 0.5) / float(samples)));
    swept /= float(samples);
  }
  color = vec4(mix(still, swept, moving), 1.0);
}`

/** Longest way any corner of the picture goes while the shutter is open, in pixels of the video. */
export function sweep(shot: Shot): number {
  const { from: a, to: b, width, view } = shot
  const scale = width / view.w
  let most = 0
  for (const x of [0, 1]) for (const y of [0, 1]) most = Math.max(most, Math.hypot(b.x + x * b.w - a.x - x * a.w, b.y + y * b.h - a.y - y * a.h))
  return most * scale
}

/**
 * Pictures that stay on the graphics card. An export draws several parts of a video in turn, each with a
 * picture of its own; with room for only one, a screen that stands still was sent again for every frame.
 */
const KEPT = 4

interface Slot {
  texture: WebGLTexture
  /** the picture in it; null = none, or one that may have changed */
  key: string | null
  mipmaps: boolean
  /** size of the pictures that are known to arrive */
  checked: string
}

const UNIFORMS = ['size', 'view', 'opens', 'closes', 'scale', 'lod', 'crispness', 'samples'] as const

export class Optics {
  private readonly canvas = new OffscreenCanvas(16, 16)
  private readonly gl: WebGL2RenderingContext
  private readonly at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
  /** the one used last comes last */
  private readonly slots: Slot[] = []

  private constructor() {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true })
    if (!gl) throw new Error('no graphics card for WebGL')
    this.gl = gl
    const program = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`shader: ${gl.getAttachedShaders(program)?.map((s) => gl.getShaderInfoLog(s)).join(' ')} ${gl.getProgramInfoLog(program)}`)
    }
    gl.useProgram(program)
    this.at = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(program, u)])) as typeof this.at
    this.addSlot()
    // The driver finishes the program when it is used for the first time, which can take seconds
    // on a busy computer. Now nobody notices; otherwise it would be in the middle of the first zoom.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.uniform1i(this.at.samples, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  private addSlot(): Slot {
    const { gl } = this
    const slot: Slot = { texture: gl.createTexture(), key: null, mipmaps: false, checked: '' }
    gl.bindTexture(gl.TEXTURE_2D, slot.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    this.slots.push(slot)
    return slot
  }

  /** The place that has this picture, or else the one to put it in; pictures without a name share one. */
  private slotFor(key: string | null): Slot {
    const { slots, gl } = this
    let at = slots.findIndex((s) => s.key === key)
    if (at < 0 && slots.length < KEPT) return this.addSlot()
    if (at < 0) at = 0
    const [slot] = slots.splice(at, 1)
    slots.push(slot!)
    gl.bindTexture(gl.TEXTURE_2D, slot!.texture)
    return slot!
  }

  /** null where the graphics card cannot do it */
  static create(): Optics | null {
    try {
      return new Optics()
    } catch (e) {
      console.warn('drawing without the graphics card:', e)
      return null
    }
  }

  /**
   * Draw a part of a picture; the result lies in the top left corner of the
   * canvas that is returned and has to be used at once. null = not possible.
   */
  draw(texture: Texture, shot: Shot): OffscreenCanvas | null {
    const { gl, canvas, at } = this
    if (gl.isContextLost()) return null
    const { width, height, view, from, to } = shot
    if (canvas.width < width || canvas.height < height) {
      canvas.width = Math.max(canvas.width, width)
      canvas.height = Math.max(canvas.height, height)
    }
    const slot = this.slotFor(texture.key)
    if (texture.key === null || texture.key !== slot.key) {
      texture.send((image) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image))
      // Asking for errors waits until the graphics card has done everything it was given, which took
      // more than half of an export. What can go wrong depends on the size, so once for each is enough.
      const size = `${texture.width}x${texture.height}`
      if (slot.checked !== size) {
        slot.key = null
        if (gl.getError() !== gl.NO_ERROR) return null
        slot.checked = size
      }
      slot.key = texture.key
      slot.mipmaps = false
    }
    const scale = width / view.w
    const smaller = scale < 0.7
    if (smaller && !slot.mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D)
      slot.mipmaps = true
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smaller ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.viewport(0, canvas.height - height, width, height)
    gl.uniform2f(at.size, texture.width, texture.height)
    gl.uniform4f(at.view, view.x, view.y, view.w, view.h)
    gl.uniform4f(at.opens, from.x, from.y, from.w, from.h)
    gl.uniform4f(at.closes, to.x, to.y, to.w, to.h)
    gl.uniform1f(at.scale, scale)
    gl.uniform1f(at.lod, smaller ? -Math.log2(scale) : 0)
    // comes in gradually, or a zoom would visibly switch it on
    const u = Math.min(1, Math.max(0, (scale - 1) / 0.35))
    gl.uniform1f(at.crispness, u * u * (3 - 2 * u))
    gl.uniform1i(at.samples, Math.max(1, Math.min(MAX_SAMPLES, Math.ceil(sweep(shot) / STEP_PX))))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return canvas
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
