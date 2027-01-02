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

// weights of four neighbours: x for a sharp curve through them, y for a soft average (branchless by interval)
vec2 wInner(float a) {
  float a2 = a * a;
  return vec2((1.5 * a - 2.5) * a2 + 1.0, (3.0 * a * a2 - 6.0 * a2 + 4.0) * (1.0 / 6.0));
}
vec2 wOuter(float a) {
  float t = 2.0 - a;
  return vec2(((-0.5 * a + 2.5) * a - 4.0) * a + 2.0, t * t * t * (1.0 / 6.0));
}

vec3 crisp(vec2 p) {
  vec2 base = floor(p - 0.5);
  vec2 f = p - 0.5 - base;
  vec2 wx0 = wOuter(1.0 + f.x);
  vec2 wx1 = wInner(f.x);
  vec2 wx2 = wInner(1.0 - f.x);
  vec2 wx3 = wOuter(2.0 - f.x);
  vec2 wy0 = wOuter(1.0 + f.y);
  vec2 wy1 = wInner(f.y);
  vec2 wy2 = wInner(1.0 - f.y);
  vec2 wy3 = wOuter(2.0 - f.y);
  ivec2 last = ivec2(size) - 1;
  ivec2 b = ivec2(base);
  int x0 = clamp(b.x - 1, 0, last.x);
  int x1 = clamp(b.x,     0, last.x);
  int x2 = clamp(b.x + 1, 0, last.x);
  int x3 = clamp(b.x + 2, 0, last.x);
  int y0 = clamp(b.y - 1, 0, last.y);
  int y1 = clamp(b.y,     0, last.y);
  int y2 = clamp(b.y + 1, 0, last.y);
  int y3 = clamp(b.y + 2, 0, last.y);

  vec3 c0 = texelFetch(picture, ivec2(x0, y0), 0).rgb;
  vec3 c1 = texelFetch(picture, ivec2(x1, y0), 0).rgb;
  vec3 c2 = texelFetch(picture, ivec2(x2, y0), 0).rgb;
  vec3 c3 = texelFetch(picture, ivec2(x3, y0), 0).rgb;
  vec3 curve = (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy0.x;
  vec3 broad = (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy0.y;

  c0 = texelFetch(picture, ivec2(x0, y1), 0).rgb;
  c1 = texelFetch(picture, ivec2(x1, y1), 0).rgb;
  c2 = texelFetch(picture, ivec2(x2, y1), 0).rgb;
  c3 = texelFetch(picture, ivec2(x3, y1), 0).rgb;
  vec3 low = min(c1, c2);
  vec3 high = max(c1, c2);
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy1.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy1.y;

  c0 = texelFetch(picture, ivec2(x0, y2), 0).rgb;
  c1 = texelFetch(picture, ivec2(x1, y2), 0).rgb;
  c2 = texelFetch(picture, ivec2(x2, y2), 0).rgb;
  c3 = texelFetch(picture, ivec2(x3, y2), 0).rgb;
  low = min(low, min(c1, c2));
  high = max(high, max(c1, c2));
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy2.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy2.y;

  c0 = texelFetch(picture, ivec2(x0, y3), 0).rgb;
  c1 = texelFetch(picture, ivec2(x1, y3), 0).rgb;
  c2 = texelFetch(picture, ivec2(x2, y3), 0).rgb;
  c3 = texelFetch(picture, ivec2(x3, y3), 0).rgb;
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy3.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy3.y;

  // never lighter or darker than the pixels around it, so no halos
  return clamp(curve + (curve - broad) * ${SHARPNESS.toFixed(2)}, low, high);
}

void main() {
  vec2 p = view.xy + at * view.zw;
  float moving = 0.0;
  vec2 a = p, b = p;
  if (samples > 1) {
    a = opens.xy + at * opens.zw;
    b = closes.xy + at * closes.zw;
    moving = smoothstep(0.4, 2.5, distance(a, b) * scale);
  }
  vec3 still = vec3(0.0);
  if (moving < 1.0) {
    if (crispness >= 1.0) still = crisp(p);
    else {
      still = plain(p);
      if (crispness > 0.0) still = mix(still, crisp(p), crispness);
    }
  }
  vec3 swept = vec3(0.0);
  if (moving > 0.0) {
    float invN = 1.0 / float(samples);
    vec2 invSize = 1.0 / size;
    vec2 uvStep = (b - a) * (invN * invSize);
    vec2 uv = a * invSize + uvStep * 0.5;
    for (int i = 0; i < samples; i++) {
      swept += textureLod(picture, uv, lod).rgb;
      uv += uvStep;
    }
    swept *= invN;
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

export interface OverlayTexture {
  key: string
  /** Optional when the GPU slot already holds this key (`hasBackOverlay`). */
  image: TexImageSource | null
}

export interface ComposeClick {
  x: number
  y: number
  radius: number
  alpha: number
}

export interface ComposeInput {
  out: { width: number; height: number }
  /** where the main picture sits, in pixels of `out` */
  content: Rect
  radius: number
  /** the camera fills `content` instead of the screen */
  covered: boolean
  /** blurred copy of the screen behind `content` */
  blurred: boolean
  darken: number
  screen: { texture: Texture; shot: Shot } | null
  back: OverlayTexture | null
  webcam: {
    texture: Texture
    rect: Rect
    radius: number
    mirror: boolean
    uv: Rect
    lod: number
    borderPx: number
    borderColor: readonly [number, number, number]
    borderAlpha: number
    shadow: { overlay: OverlayTexture; rect: Rect; alpha: number } | null
  } | null
  clicks: { color: readonly [number, number, number]; items: ComposeClick[] } | null
  cursor: {
    overlay: OverlayTexture
    side: number
    room: number
    a: readonly [number, number]
    m: readonly [number, number]
    b: readonly [number, number]
    first: number
    length: number
    steps: number
    bounds: Rect
  } | null
  caption: { overlay: OverlayTexture; rect: Rect } | null
}

const COMPOSE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_screen, u_back, u_cam, u_camShadow, u_cursor, u_caption;
uniform vec2 u_out, u_screenSize;
uniform vec4 u_content, u_view, u_opens, u_closes;
uniform float u_radius, u_scale, u_lod, u_crispness, u_darken;
uniform int u_samples, u_covered, u_blurred, u_hasBack;

uniform int u_camActive, u_camHasShadow;
uniform vec4 u_camRect, u_camUv, u_camShadowRect, u_camBorderColor;
uniform float u_camRadius, u_camMirror, u_camLod, u_camBorderPx, u_camShadowAlpha;

uniform int u_clickCount;
uniform vec3 u_clickColor;
uniform vec4 u_clicks[4];

uniform int u_cursorSteps;
uniform vec4 u_cursorBounds;
uniform vec2 u_cursorA, u_cursorM, u_cursorB;
uniform float u_cursorSide, u_cursorRoom, u_cursorFirst, u_cursorLen;

uniform int u_capActive;
uniform vec4 u_capRect;

out vec4 outColor;

vec3 plain(vec2 p) { return textureLod(u_screen, p / u_screenSize, u_lod).rgb; }

vec2 wInner(float a) {
  float a2 = a * a;
  return vec2((1.5 * a - 2.5) * a2 + 1.0, (3.0 * a * a2 - 6.0 * a2 + 4.0) * (1.0 / 6.0));
}
vec2 wOuter(float a) {
  float t = 2.0 - a;
  return vec2(((-0.5 * a + 2.5) * a - 4.0) * a + 2.0, t * t * t * (1.0 / 6.0));
}

vec3 crisp(vec2 p) {
  vec2 base = floor(p - 0.5);
  vec2 f = p - 0.5 - base;
  vec2 wx0 = wOuter(1.0 + f.x);
  vec2 wx1 = wInner(f.x);
  vec2 wx2 = wInner(1.0 - f.x);
  vec2 wx3 = wOuter(2.0 - f.x);
  vec2 wy0 = wOuter(1.0 + f.y);
  vec2 wy1 = wInner(f.y);
  vec2 wy2 = wInner(1.0 - f.y);
  vec2 wy3 = wOuter(2.0 - f.y);
  ivec2 last = ivec2(u_screenSize) - 1;
  ivec2 b = ivec2(base);
  int x0 = clamp(b.x - 1, 0, last.x);
  int x1 = clamp(b.x,     0, last.x);
  int x2 = clamp(b.x + 1, 0, last.x);
  int x3 = clamp(b.x + 2, 0, last.x);
  int y0 = clamp(b.y - 1, 0, last.y);
  int y1 = clamp(b.y,     0, last.y);
  int y2 = clamp(b.y + 1, 0, last.y);
  int y3 = clamp(b.y + 2, 0, last.y);

  vec3 c0 = texelFetch(u_screen, ivec2(x0, y0), 0).rgb;
  vec3 c1 = texelFetch(u_screen, ivec2(x1, y0), 0).rgb;
  vec3 c2 = texelFetch(u_screen, ivec2(x2, y0), 0).rgb;
  vec3 c3 = texelFetch(u_screen, ivec2(x3, y0), 0).rgb;
  vec3 curve = (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy0.x;
  vec3 broad = (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy0.y;

  c0 = texelFetch(u_screen, ivec2(x0, y1), 0).rgb;
  c1 = texelFetch(u_screen, ivec2(x1, y1), 0).rgb;
  c2 = texelFetch(u_screen, ivec2(x2, y1), 0).rgb;
  c3 = texelFetch(u_screen, ivec2(x3, y1), 0).rgb;
  vec3 low = min(c1, c2);
  vec3 high = max(c1, c2);
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy1.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy1.y;

  c0 = texelFetch(u_screen, ivec2(x0, y2), 0).rgb;
  c1 = texelFetch(u_screen, ivec2(x1, y2), 0).rgb;
  c2 = texelFetch(u_screen, ivec2(x2, y2), 0).rgb;
  c3 = texelFetch(u_screen, ivec2(x3, y2), 0).rgb;
  low = min(low, min(c1, c2));
  high = max(high, max(c1, c2));
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy2.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy2.y;

  c0 = texelFetch(u_screen, ivec2(x0, y3), 0).rgb;
  c1 = texelFetch(u_screen, ivec2(x1, y3), 0).rgb;
  c2 = texelFetch(u_screen, ivec2(x2, y3), 0).rgb;
  c3 = texelFetch(u_screen, ivec2(x3, y3), 0).rgb;
  curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy3.x;
  broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy3.y;

  return clamp(curve + (curve - broad) * ${SHARPNESS.toFixed(2)}, low, high);
}

float sdRoundBox(vec2 p, vec4 rect, float rad) {
  vec2 halfSize = rect.zw * 0.5;
  float r = min(rad, min(halfSize.x, halfSize.y));
  vec2 q = abs(p - (rect.xy + halfSize)) - (halfSize - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 sampleWebcam(vec2 px, vec4 rect) {
  vec2 uv = (px - rect.xy) / rect.zw;
  if (u_camMirror > 0.5) uv.x = 1.0 - uv.x;
  vec2 base = u_camUv.xy + uv * u_camUv.zw;
  if (u_camLod > 0.0) {
    // 4-tap supersample inside the bubble only: avoids generating an 11-level mipmap pyramid
    // across the full 1080p webcam texture 30 times/sec
    vec2 d = (u_camUv.zw / rect.zw) * 0.25;
    return (
      texture(u_cam, base + vec2(-d.x, -d.y)).rgb +
      texture(u_cam, base + vec2( d.x, -d.y)).rgb +
      texture(u_cam, base + vec2(-d.x,  d.y)).rgb +
      texture(u_cam, base + vec2( d.x,  d.y)).rgb
    ) * 0.25;
  }
  return texture(u_cam, base).rgb;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_out.y - gl_FragCoord.y);
  vec2 outUv = px / u_out;

  vec3 col = vec3(0.0);
  bool inContent = px.x >= u_content.x - 1.0 && px.x <= u_content.x + u_content.z + 1.0 &&
                   px.y >= u_content.y - 1.0 && px.y <= u_content.y + u_content.w + 1.0;
  // Inside the opaque content interior (well away from rounded corners), u_back is transparent
  // (destination-out hole in normal mode) or fully occluded by mainCol (blur mode) — skip the texture fetch (~80% of pixels).
  bool strictlyInside = px.x > u_content.x + 1.5 && px.x < u_content.x + u_content.z - 1.5 &&
                        px.y > u_content.y + 1.5 && px.y < u_content.y + u_content.w - 1.5 &&
                        (u_radius <= 0.0 ||
                         (px.x > u_content.x + u_radius + 1.5 && px.x < u_content.x + u_content.z - u_radius - 1.5) ||
                         (px.y > u_content.y + u_radius + 1.5 && px.y < u_content.y + u_content.w - u_radius - 1.5));
  vec4 bg = (u_hasBack != 0 && !strictlyInside) ? texture(u_back, outUv) : vec4(0.0);

  if (inContent && (u_blurred != 0 || bg.a < 0.999)) {
    float mask = (u_blurred != 0 && !strictlyInside)
      ? (u_radius > 0.0 ? clamp(0.5 - sdRoundBox(px, u_content, u_radius), 0.0, 1.0) : clamp(0.5 - max(max(u_content.x - px.x, px.x - (u_content.x + u_content.z)), max(u_content.y - px.y, px.y - (u_content.y + u_content.w))), 0.0, 1.0))
      : 1.0;
    vec3 mainCol = vec3(0.0);
    if (mask > 0.0) {
      if (u_covered != 0) {
        mainCol = sampleWebcam(px, u_content);
      } else {
        vec2 at = (px - u_content.xy) / u_content.zw;
        vec2 p = u_view.xy + at * u_view.zw;
        float moving = 0.0;
        vec2 a = p, b = p;
        if (u_samples > 1) {
          a = u_opens.xy + at * u_opens.zw;
          b = u_closes.xy + at * u_closes.zw;
          moving = smoothstep(0.4, 2.5, distance(a, b) * u_scale);
        }
        vec3 still = vec3(0.0);
        if (moving < 1.0) {
          if (u_crispness >= 1.0) still = crisp(p);
          else {
            still = plain(p);
            if (u_crispness > 0.0) still = mix(still, crisp(p), u_crispness);
          }
        }
        vec3 swept = vec3(0.0);
        if (moving > 0.0) {
          float invN = 1.0 / float(u_samples);
          vec2 invSize = 1.0 / u_screenSize;
          vec2 uvStep = (b - a) * (invN * invSize);
          vec2 uv = a * invSize + uvStep * 0.5;
          for (int i = 0; i < u_samples; i++) {
            swept += textureLod(u_screen, uv, u_lod).rgb;
            uv += uvStep;
          }
          swept *= invN;
        }
        mainCol = mix(still, swept, moving);

        if (u_clickCount > 0) {
          for (int i = 0; i < 4; i++) {
            if (i >= u_clickCount) break;
            vec4 cl = u_clicks[i];
            float d = length(px - cl.xy) / cl.z;
            if (d < 1.0) {
              float ca = d < 0.55 ? mix(cl.w, cl.w * 0.6, d / 0.55) : mix(cl.w * 0.6, 0.0, (d - 0.55) / 0.45);
              mainCol = mix(mainCol, u_clickColor, ca);
            }
          }
        }

        if (u_cursorSteps > 0 &&
            px.x >= u_cursorBounds.x && px.x <= u_cursorBounds.x + u_cursorBounds.z &&
            px.y >= u_cursorBounds.y && px.y <= u_cursorBounds.y + u_cursorBounds.w) {
          if (u_cursorSteps == 1) {
            vec2 cuv = (px - (u_cursorM - vec2(u_cursorRoom))) / u_cursorSide;
            if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
              vec4 cur = texture(u_cursor, cuv);
              mainCol = cur.rgb + mainCol * (1.0 - cur.a);
            }
          } else {
            vec4 curSum = vec4(0.0);
            for (int i = 0; i < 51; i++) {
              if (i >= u_cursorSteps) break;
              float s = ((float(i) + 0.5) / float(u_cursorSteps)) * u_cursorLen;
              vec2 cp = s < u_cursorFirst
                ? mix(u_cursorA, u_cursorM, s / max(1e-6, u_cursorFirst))
                : mix(u_cursorM, u_cursorB, (s - u_cursorFirst) / max(1e-6, u_cursorLen - u_cursorFirst));
              vec2 cuv = (px - (cp - vec2(u_cursorRoom))) / u_cursorSide;
              if (cuv.x >= 0.0 && cuv.x <= 1.0 && cuv.y >= 0.0 && cuv.y <= 1.0) {
                curSum += texture(u_cursor, cuv);
              }
            }
            curSum /= float(u_cursorSteps);
            mainCol = curSum.rgb + mainCol * (1.0 - curSum.a);
          }
        }
      }
    }

    if (u_blurred != 0) {
      if (mask < 1.0) {
        // Only fetch the mip-6 blurred backdrop outside the opaque interior (~85% fewer fetches!)
        vec3 blurBg = textureLod(u_screen, outUv, 6.0).rgb * (1.0 - u_darken);
        col = bg.rgb + blurBg * (1.0 - bg.a);
        col = mix(col, mainCol, mask);
      } else {
        col = mainCol;
      }
    } else {
      col = bg.rgb + mainCol * (1.0 - bg.a);
    }
  } else if (u_blurred != 0) {
    vec3 blurBg = textureLod(u_screen, outUv, 6.0).rgb * (1.0 - u_darken);
    col = bg.rgb + blurBg * (1.0 - bg.a);
  } else {
    col = bg.rgb;
  }

  if (u_camActive != 0 && u_covered == 0) {
    if (u_camHasShadow != 0 &&
        px.x >= u_camShadowRect.x && px.x <= u_camShadowRect.x + u_camShadowRect.z &&
        px.y >= u_camShadowRect.y && px.y <= u_camShadowRect.y + u_camShadowRect.w) {
      vec2 suv = (px - u_camShadowRect.xy) / u_camShadowRect.zw;
      vec4 sh = texture(u_camShadow, suv) * u_camShadowAlpha;
      col = sh.rgb + col * (1.0 - sh.a);
    }
    if (px.x >= u_camRect.x - 1.0 && px.x <= u_camRect.x + u_camRect.z + 1.0 &&
        px.y >= u_camRect.y - 1.0 && px.y <= u_camRect.y + u_camRect.w + 1.0) {
      float dist = sdRoundBox(px, u_camRect, u_camRadius);
      float mask = clamp(0.5 - dist, 0.0, 1.0);
      if (mask > 0.0) {
        vec3 camCol = sampleWebcam(px, u_camRect);
        col = mix(col, camCol, mask);
        if (u_camBorderPx > 0.0 && u_camBorderColor.a > 0.0) {
          float inner = clamp(0.5 - (dist + u_camBorderPx), 0.0, 1.0);
          float border = max(0.0, mask - inner);
          col = mix(col, u_camBorderColor.rgb, border * u_camBorderColor.a);
        }
      }
    }
  }

  if (u_capActive != 0 &&
      px.x >= u_capRect.x && px.x <= u_capRect.x + u_capRect.z &&
      px.y >= u_capRect.y && px.y <= u_capRect.y + u_capRect.w) {
    vec4 cap = texture(u_caption, (px - u_capRect.xy) / u_capRect.zw);
    col = cap.rgb + col * (1.0 - cap.a);
  }

  outColor = vec4(col, 1.0);
}`

/**
 * Video textures that stay on the graphics card, kept in separate pools for screen
 * and webcam so rapidly changing webcam frames never evict still screen textures.
 */
const DEFAULT_POOL_SLOTS = 4

export interface OpticsOptions {
  /** Existing canvas to render directly into (zero-copy presentation); defaults to an OffscreenCanvas. */
  canvas?: HTMLCanvasElement | OffscreenCanvas
  /** Video texture slots per pool (1 for live/preview, 4 for multi-lane export). */
  poolSlots?: number
}

interface Slot {
  texture: WebGLTexture
  /** the picture in it; null = none, or one that may have changed */
  key: string | null
  mipmaps: boolean
  minFilterMip: boolean | null
}

interface OverlaySlot {
  texture: WebGLTexture
  key: string | null
}

const UNIFORMS = ['size', 'view', 'opens', 'closes', 'scale', 'lod', 'crispness', 'samples'] as const
const COMPOSE_UNIFORMS = [
  'u_screen', 'u_back', 'u_cam', 'u_camShadow', 'u_cursor', 'u_caption',
  'u_out', 'u_screenSize', 'u_content', 'u_view', 'u_opens', 'u_closes',
  'u_radius', 'u_scale', 'u_lod', 'u_crispness', 'u_darken',
  'u_samples', 'u_covered', 'u_blurred', 'u_hasBack',
  'u_camActive', 'u_camHasShadow', 'u_camRect', 'u_camUv', 'u_camShadowRect', 'u_camBorderColor',
  'u_camRadius', 'u_camMirror', 'u_camLod', 'u_camBorderPx', 'u_camShadowAlpha',
  'u_clickCount', 'u_clickColor', 'u_clicks',
  'u_cursorSteps', 'u_cursorBounds', 'u_cursorA', 'u_cursorM', 'u_cursorB',
  'u_cursorSide', 'u_cursorRoom', 'u_cursorFirst', 'u_cursorLen',
  'u_capActive', 'u_capRect'
] as const

function compileProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`shader: ${gl.getAttachedShaders(program)?.map((s) => gl.getShaderInfoLog(s)).join(' ')} ${gl.getProgramInfoLog(program)}`)
  }
  return program
}

export class Optics {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas
  private readonly gl: WebGL2RenderingContext
  private readonly poolSlots: number
  private readonly drawProgram: WebGLProgram
  private readonly composeProgram: WebGLProgram
  private activeProgram: WebGLProgram
  private readonly at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
  private readonly cat: Record<(typeof COMPOSE_UNIFORMS)[number], WebGLUniformLocation | null>
  /** Separate LRU pools for screen (unit 0) and webcam (unit 2) so neither evicts the other */
  private readonly screenSlots: Slot[] = []
  private readonly webcamSlots: Slot[] = []
  /** Sizes already verified with gl.getError() — avoids synchronous GPU pipeline stalls on slot reuse */
  private readonly checkedSizes = new Set<number>()
  private readonly overlays: { back: OverlaySlot; camShadow: OverlaySlot; cursor: OverlaySlot; caption: OverlaySlot }
  private readonly clickData = new Float32Array(16)
  private vpX = -1; private vpY = -1; private vpW = -1; private vpH = -1
  private cValid = false
  private cOutW = 0; private cOutH = 0
  private cCx = 0; private cCy = 0; private cCw = 0; private cCh = 0
  private cRadius = -1; private cCovered = -1; private cBlurred = -1; private cDarken = -1; private cHasBack = -1
  private cScrW = -1; private cScrH = -1
  private cCamActive = -1; private cCamHasShadow = -1; private cCamMirror = -1; private cCamBorderPx = -1
  private cClickCount = -1; private cCursorSteps = -1; private cCapActive = -1

  private constructor(opts: OpticsOptions = {}) {
    this.canvas = opts.canvas ?? new OffscreenCanvas(16, 16)
    this.poolSlots = Math.max(1, opts.poolSlots ?? DEFAULT_POOL_SLOTS)
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('no graphics card for WebGL')
    this.gl = gl
    this.drawProgram = compileProgram(gl, VERTEX, FRAGMENT)
    this.composeProgram = compileProgram(gl, VERTEX, COMPOSE_FRAGMENT)
    this.at = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(this.drawProgram, u)])) as typeof this.at
    this.cat = Object.fromEntries(COMPOSE_UNIFORMS.map((u) => [u, gl.getUniformLocation(this.composeProgram, u)])) as typeof this.cat

    gl.useProgram(this.composeProgram)
    gl.uniform1i(this.cat.u_screen, 0)
    gl.uniform1i(this.cat.u_back, 1)
    gl.uniform1i(this.cat.u_cam, 2)
    gl.uniform1i(this.cat.u_camShadow, 3)
    gl.uniform1i(this.cat.u_cursor, 4)
    gl.uniform1i(this.cat.u_caption, 5)

    const makeOverlay = (): OverlaySlot => {
      const texture = gl.createTexture()
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
      return { texture, key: null }
    }
    this.overlays = {
      back: makeOverlay(),
      camShadow: makeOverlay(),
      cursor: makeOverlay(),
      caption: makeOverlay()
    }

    gl.useProgram(this.composeProgram)
    this.activeProgram = this.composeProgram
    gl.activeTexture(gl.TEXTURE0)
    this.addSlot(this.screenSlots)
    // The driver finishes both programs when used for the first time, which can take seconds
    // on a busy computer. Now nobody notices; otherwise it would be in the middle of the first zoom.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.uniform2f(this.cat.u_out, 16, 16)
    gl.uniform4f(this.cat.u_content, 0, 0, 16, 16)
    gl.uniform1i(this.cat.u_samples, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.useProgram(this.drawProgram)
    this.activeProgram = this.drawProgram
    gl.uniform1i(this.at.samples, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  private addSlot(pool: Slot[]): Slot {
    const { gl } = this
    const slot: Slot = { texture: gl.createTexture(), key: null, mipmaps: false, minFilterMip: null }
    gl.bindTexture(gl.TEXTURE_2D, slot.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    pool.push(slot)
    return slot
  }

  /** The place that has this picture, or else the one to put it in; unkeyed streams get one slot per unit. */
  private slotFor(pool: Slot[], key: string, unit: number): Slot {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0 + unit)
    const last = pool.length - 1
    if (last >= 0 && pool[last]!.key === key) {
      const slot = pool[last]!
      gl.bindTexture(gl.TEXTURE_2D, slot.texture)
      return slot
    }
    let at = pool.findIndex((s) => s.key === key)
    if (at < 0 && pool.length < this.poolSlots) return this.addSlot(pool)
    if (at < 0) at = 0
    const slot = pool[at]!
    if (at !== last) {
      pool.splice(at, 1)
      pool.push(slot)
    }
    gl.bindTexture(gl.TEXTURE_2D, slot.texture)
    return slot
  }

  private uploadVideo(pool: Slot[], texture: Texture, unit: number, needMipmaps: boolean): Slot | null {
    const { gl } = this
    const alwaysUpload = texture.key === null
    const slotKey = texture.key ?? `__unit_${unit}`
    const slot = this.slotFor(pool, slotKey, unit)
    if (alwaysUpload || slot.key !== slotKey) {
      texture.send((image) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image))
      // Asking for errors waits until the graphics card has done everything it was given, which took
      // more than half of an export. What can go wrong depends on the size, so once per size is enough.
      const size = texture.width * 65536 + texture.height
      if (!this.checkedSizes.has(size)) {
        slot.key = null
        if (gl.getError() !== gl.NO_ERROR) return null
        this.checkedSizes.add(size)
      }
      slot.key = slotKey
      slot.mipmaps = false
    }
    if (needMipmaps && !slot.mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D)
      slot.mipmaps = true
    }
    if (slot.minFilterMip !== needMipmaps) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, needMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
      slot.minFilterMip = needMipmaps
    }
    return slot
  }

  /** True when the GPU already holds the static surroundings texture for `key`. */
  hasBackOverlay(key: string): boolean {
    return this.overlays.back.key === key
  }

  private bindOverlay(slot: OverlaySlot, overlay: OverlayTexture, unit: number): void {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, slot.texture)
    if (slot.key !== overlay.key && overlay.image) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, overlay.image)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
      slot.key = overlay.key
    }
  }

  /** null where the graphics card cannot do it */
  static create(opts?: OpticsOptions): Optics | null {
    try {
      return new Optics(opts)
    } catch (e) {
      console.warn('drawing without the graphics card:', e)
      return null
    }
  }

  /**
   * Draw a part of a picture; the result lies in the top left corner of the
   * canvas that is returned and has to be used at once. null = not possible.
   */
  draw(texture: Texture, shot: Shot): HTMLCanvasElement | OffscreenCanvas | null {
    const { gl, canvas, at } = this
    if (gl.isContextLost()) return null
    const { width, height, view, from, to } = shot
    if (canvas.width < width || canvas.height < height) {
      canvas.width = Math.max(canvas.width, width)
      canvas.height = Math.max(canvas.height, height)
    }
    const scale = width / view.w
    const smaller = scale < 0.7
    if (!this.uploadVideo(this.screenSlots, texture, 0, smaller)) return null
    if (this.activeProgram !== this.drawProgram) {
      gl.useProgram(this.drawProgram)
      this.activeProgram = this.drawProgram
    }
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

  /**
   * Draw the entire scene (background, screen with upscaling/motion blur, webcam with
   * rounded corners/shadow/border, clicks, cursor and captions) in one GPU pass.
   * The returned canvas has exact size `out` and has to be used before the next call.
   */
  compose(input: ComposeInput): HTMLCanvasElement | OffscreenCanvas | null {
    const { gl, canvas, cat } = this
    if (gl.isContextLost()) return null
    const { out, content, screen, webcam, back, clicks, cursor, caption } = input
    if (canvas.width !== out.width || canvas.height !== out.height) {
      canvas.width = out.width
      canvas.height = out.height
    }

    if (screen) {
      const scale = screen.shot.width / screen.shot.view.w
      const needMips = input.blurred || scale < 0.7
      if (!this.uploadVideo(this.screenSlots, screen.texture, 0, needMips)) return null
    }
    if (back) this.bindOverlay(this.overlays.back, back, 1)
    if (webcam) {
      if (!this.uploadVideo(this.webcamSlots, webcam.texture, 2, false)) return null
      if (webcam.shadow) this.bindOverlay(this.overlays.camShadow, webcam.shadow.overlay, 3)
    }
    if (cursor) this.bindOverlay(this.overlays.cursor, cursor.overlay, 4)
    if (caption) this.bindOverlay(this.overlays.caption, caption.overlay, 5)

    if (this.activeProgram !== this.composeProgram) {
      gl.useProgram(this.composeProgram)
      this.activeProgram = this.composeProgram
    }
    if (this.vpX !== 0 || this.vpY !== 0 || this.vpW !== out.width || this.vpH !== out.height) {
      gl.viewport(0, 0, out.width, out.height)
      this.vpX = 0; this.vpY = 0; this.vpW = out.width; this.vpH = out.height
    }
    const valid = this.cValid
    if (!valid || this.cOutW !== out.width || this.cOutH !== out.height) {
      gl.uniform2f(cat.u_out, out.width, out.height)
      this.cOutW = out.width; this.cOutH = out.height
    }
    if (!valid || this.cCx !== content.x || this.cCy !== content.y || this.cCw !== content.w || this.cCh !== content.h) {
      gl.uniform4f(cat.u_content, content.x, content.y, content.w, content.h)
      this.cCx = content.x; this.cCy = content.y; this.cCw = content.w; this.cCh = content.h
    }
    if (!valid || this.cRadius !== input.radius) {
      gl.uniform1f(cat.u_radius, input.radius)
      this.cRadius = input.radius
    }
    const coveredI = input.covered ? 1 : 0
    if (!valid || this.cCovered !== coveredI) {
      gl.uniform1i(cat.u_covered, coveredI)
      this.cCovered = coveredI
    }
    const blurredI = input.blurred ? 1 : 0
    if (!valid || this.cBlurred !== blurredI) {
      gl.uniform1i(cat.u_blurred, blurredI)
      this.cBlurred = blurredI
    }
    if (!valid || this.cDarken !== input.darken) {
      gl.uniform1f(cat.u_darken, input.darken)
      this.cDarken = input.darken
    }
    const hasBackI = back ? 1 : 0
    if (!valid || this.cHasBack !== hasBackI) {
      gl.uniform1i(cat.u_hasBack, hasBackI)
      this.cHasBack = hasBackI
    }

    if (screen) {
      const { view, from, to, width } = screen.shot
      const scale = width / view.w
      const smaller = scale < 0.7
      const u = Math.min(1, Math.max(0, (scale - 1) / 0.35))
      const samples = Math.max(1, Math.min(MAX_SAMPLES, Math.ceil(sweep(screen.shot) / STEP_PX)))
      if (!valid || this.cScrW !== screen.texture.width || this.cScrH !== screen.texture.height) {
        gl.uniform2f(cat.u_screenSize, screen.texture.width, screen.texture.height)
        this.cScrW = screen.texture.width; this.cScrH = screen.texture.height
      }
      gl.uniform4f(cat.u_view, view.x, view.y, view.w, view.h)
      if (samples > 1) {
        gl.uniform4f(cat.u_opens, from.x, from.y, from.w, from.h)
        gl.uniform4f(cat.u_closes, to.x, to.y, to.w, to.h)
        gl.uniform1f(cat.u_scale, scale)
      }
      gl.uniform1f(cat.u_lod, smaller ? -Math.log2(scale) : 0)
      gl.uniform1f(cat.u_crispness, u * u * (3 - 2 * u))
      gl.uniform1i(cat.u_samples, samples)
    } else {
      gl.uniform1i(cat.u_samples, 1)
    }

    if (webcam) {
      if (!valid || this.cCamActive !== 1) {
        gl.uniform1i(cat.u_camActive, 1)
        this.cCamActive = 1
      }
      gl.uniform4f(cat.u_camRect, webcam.rect.x, webcam.rect.y, webcam.rect.w, webcam.rect.h)
      gl.uniform4f(cat.u_camUv, webcam.uv.x, webcam.uv.y, webcam.uv.w, webcam.uv.h)
      gl.uniform1f(cat.u_camRadius, webcam.radius)
      const mirrorF = webcam.mirror ? 1 : 0
      if (!valid || this.cCamMirror !== mirrorF) {
        gl.uniform1f(cat.u_camMirror, mirrorF)
        this.cCamMirror = mirrorF
      }
      gl.uniform1f(cat.u_camLod, webcam.lod)
      if (!valid || this.cCamBorderPx !== webcam.borderPx) {
        gl.uniform1f(cat.u_camBorderPx, webcam.borderPx)
        this.cCamBorderPx = webcam.borderPx
      }
      gl.uniform4f(cat.u_camBorderColor, webcam.borderColor[0] / 255, webcam.borderColor[1] / 255, webcam.borderColor[2] / 255, webcam.borderAlpha)
      if (webcam.shadow) {
        const s = webcam.shadow
        if (!valid || this.cCamHasShadow !== 1) {
          gl.uniform1i(cat.u_camHasShadow, 1)
          this.cCamHasShadow = 1
        }
        gl.uniform4f(cat.u_camShadowRect, s.rect.x, s.rect.y, s.rect.w, s.rect.h)
        gl.uniform1f(cat.u_camShadowAlpha, s.alpha)
      } else if (!valid || this.cCamHasShadow !== 0) {
        gl.uniform1i(cat.u_camHasShadow, 0)
        this.cCamHasShadow = 0
      }
    } else {
      if (!valid || this.cCamActive !== 0) {
        gl.uniform1i(cat.u_camActive, 0)
        this.cCamActive = 0
      }
      if (!valid || this.cCamHasShadow !== 0) {
        gl.uniform1i(cat.u_camHasShadow, 0)
        this.cCamHasShadow = 0
      }
    }

    const clickCount = clicks ? Math.min(4, clicks.items.length) : 0
    if (!valid || this.cClickCount !== clickCount) {
      gl.uniform1i(cat.u_clickCount, clickCount)
      this.cClickCount = clickCount
    }
    if (clickCount > 0 && clicks) {
      gl.uniform3f(cat.u_clickColor, clicks.color[0] / 255, clicks.color[1] / 255, clicks.color[2] / 255)
      for (let i = 0; i < clickCount; i++) {
        const c = clicks.items[i]!
        this.clickData[i * 4] = c.x
        this.clickData[i * 4 + 1] = c.y
        this.clickData[i * 4 + 2] = c.radius
        this.clickData[i * 4 + 3] = c.alpha
      }
      gl.uniform4fv(cat.u_clicks, this.clickData)
    }

    if (cursor) {
      if (!valid || this.cCursorSteps !== cursor.steps) {
        gl.uniform1i(cat.u_cursorSteps, cursor.steps)
        this.cCursorSteps = cursor.steps
      }
      gl.uniform4f(cat.u_cursorBounds, cursor.bounds.x, cursor.bounds.y, cursor.bounds.w, cursor.bounds.h)
      gl.uniform2f(cat.u_cursorA, cursor.a[0], cursor.a[1])
      gl.uniform2f(cat.u_cursorM, cursor.m[0], cursor.m[1])
      gl.uniform2f(cat.u_cursorB, cursor.b[0], cursor.b[1])
      gl.uniform1f(cat.u_cursorSide, cursor.side)
      gl.uniform1f(cat.u_cursorRoom, cursor.room)
      gl.uniform1f(cat.u_cursorFirst, cursor.first)
      gl.uniform1f(cat.u_cursorLen, cursor.length)
    } else if (!valid || this.cCursorSteps !== 0) {
      gl.uniform1i(cat.u_cursorSteps, 0)
      this.cCursorSteps = 0
    }

    if (caption) {
      if (!valid || this.cCapActive !== 1) {
        gl.uniform1i(cat.u_capActive, 1)
        this.cCapActive = 1
      }
      gl.uniform4f(cat.u_capRect, caption.rect.x, caption.rect.y, caption.rect.w, caption.rect.h)
    } else if (!valid || this.cCapActive !== 0) {
      gl.uniform1i(cat.u_capActive, 0)
      this.cCapActive = 0
    }
    this.cValid = true

    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return canvas
  }

  /** Present an already-drawn 2D canvas directly to this WebGL2 surface (used for rare transition fallbacks). */
  presentImage(image: TexImageSource, width: number, height: number): boolean {
    const { gl, canvas, cat } = this
    if (gl.isContextLost()) return false
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    this.overlays.back.key = null
    this.bindOverlay(this.overlays.back, { key: '__present', image }, 1)
    this.overlays.back.key = null
    if (this.activeProgram !== this.composeProgram) {
      gl.useProgram(this.composeProgram)
      this.activeProgram = this.composeProgram
    }
    this.cValid = false
    this.vpX = 0; this.vpY = 0; this.vpW = width; this.vpH = height
    gl.viewport(0, 0, width, height)
    gl.uniform2f(cat.u_out, width, height)
    gl.uniform4f(cat.u_content, -10, -10, 0, 0)
    gl.uniform1i(cat.u_covered, 0)
    gl.uniform1i(cat.u_blurred, 0)
    gl.uniform1i(cat.u_hasBack, 1)
    gl.uniform1i(cat.u_camActive, 0)
    gl.uniform1i(cat.u_camHasShadow, 0)
    gl.uniform1i(cat.u_clickCount, 0)
    gl.uniform1i(cat.u_cursorSteps, 0)
    gl.uniform1i(cat.u_capActive, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return true
  }

  dispose(): void {
    const { gl } = this
    if (!gl.isContextLost()) {
      for (const s of this.screenSlots) gl.deleteTexture(s.texture)
      for (const s of this.webcamSlots) gl.deleteTexture(s.texture)
      for (const o of Object.values(this.overlays)) gl.deleteTexture(o.texture)
      gl.deleteProgram(this.drawProgram)
      gl.deleteProgram(this.composeProgram)
    }
    this.screenSlots.length = 0
    this.webcamSlots.length = 0
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    this.canvas.width = 0
    this.canvas.height = 0
  }
}
