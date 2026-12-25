/**
 * Puts running NV12 pictures on a canvas through two textures that are used again
 * for every picture. Making a VideoFrame of each one and drawing that is shorter,
 * but the graphics driver keeps hundreds of them for a while: about 1 GB at 60
 * pictures per second.
 */
const VERTEX = `#version 300 es
out vec2 at;
void main() {
  vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  at = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

// BT.709 with the limited range of video: the way FFmpeg made the picture (livePictureArgs)
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D light, tint;
uniform bool finished; // a picture that has its colors already
in vec2 at;
out vec4 color;
void main() {
  if (finished) {
    color = vec4(texture(light, at).rgb, 1.0);
    return;
  }
  float y = (texture(light, at).r * 255.0 - 16.0) / 219.0;
  vec2 c = (texture(tint, at).rg * 255.0 - 128.0) / 224.0;
  color = vec4(clamp(vec3(y + 1.5748 * c.y, y - 0.1873 * c.x - 0.4681 * c.y, y + 1.8556 * c.x), 0.0, 1.0), 1.0);
}`

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas
/** a canvas keeps its way of drawing for good, so whoever uses it next gets the same one */
const screens = new WeakMap<AnyCanvas, PictureScreen>()

export class PictureScreen {
  private width = 0
  private height = 0
  private program: WebGLProgram | null = null
  private planes: WebGLTexture[] = []
  private finished: WebGLUniformLocation | null = null

  private constructor(private readonly canvas: AnyCanvas, private readonly gl: WebGL2RenderingContext) {
    this.prepare()
    // a graphics driver can start over, for example after an update
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault())
    canvas.addEventListener('webglcontextrestored', () => this.prepare())
  }

  /** null where the graphics card cannot do it; the canvas can be used in another way then */
  static on(canvas: AnyCanvas): PictureScreen | null {
    const known = screens.get(canvas)
    if (known) return known
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, failIfMajorPerformanceCaveat: true }) as WebGL2RenderingContext | null
    if (!gl) return null
    const made = new PictureScreen(canvas, gl)
    screens.set(canvas, made)
    return made
  }

  /** Release WebGL context and textures right away when the preview canvas unmounts. */
  static dispose(canvas: AnyCanvas): void {
    const known = screens.get(canvas)
    if (!known) return
    screens.delete(canvas)
    const { gl } = known
    if (!gl.isContextLost()) {
      for (const tex of known.planes) gl.deleteTexture(tex)
      if (known.program) gl.deleteProgram(known.program)
    }
    known.planes = []
    known.program = null
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.width = 0
    canvas.height = 0
  }

  private prepare(): void {
    const { gl } = this
    const program = gl.createProgram()
    this.program = program
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    gl.useProgram(program)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    this.finished = gl.getUniformLocation(program, 'finished')
    this.planes = ['light', 'tint'].map((name, unit) => {
      const texture = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      for (const [what, how] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]] as const) {
        gl.texParameteri(gl.TEXTURE_2D, what, how)
      }
      gl.uniform1i(gl.getUniformLocation(program, name), unit)
      return texture
    })
    this.width = this.height = 0 // the textures have no size yet
  }

  private resize(width: number, height: number): void {
    this.canvas.width = width
    this.canvas.height = height
    this.gl.viewport(0, 0, width, height)
  }

  /** `data`: NV12, all of the light first, then the tint in half the size */
  show({ width, height, data }: { width: number; height: number; data: Uint8Array }): void {
    const { gl } = this
    const fresh = width !== this.width || height !== this.height
    if (fresh) this.resize((this.width = width), (this.height = height))
    const send = (unit: 0 | 1, w: number, h: number, inside: number, format: number, from: number): void => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, this.planes[unit]!)
      if (fresh) gl.texImage2D(gl.TEXTURE_2D, 0, inside, w, h, 0, format, gl.UNSIGNED_BYTE, null)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, gl.UNSIGNED_BYTE, data, from)
    }
    send(0, width, height, gl.R8, gl.RED, 0)
    send(1, width / 2, height / 2, gl.RG8, gl.RG, width * height)
    gl.uniform1i(this.finished, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** a single picture that is not NV12 */
  showImage(image: ImageBitmap): void {
    const { gl } = this
    this.resize(image.width, image.height)
    this.width = this.height = 0 // the next running picture has to set up its textures again
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.planes[0]!)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.uniform1i(this.finished, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
}
