// D3D11 HLSL shaders for Zoomies native helper:
//   - VSMain: fullscreen triangle from SV_VertexID
//   - PSDownscaleBgra: GPU bilinear crop + downscale for Phase 1 preview & Phase 2 capture
//   - PSNv12ToBgra: BT.709 studio-range NV12 -> BGRA upload so mipmaps work seamlessly
//   - PSCompose: 1:1 port of WebGL2 COMPOSE_FRAGMENT (src/shared/render/optics.ts)

struct VSOut {
    float4 pos : SV_Position;
    float2 uv  : TEXCOORD0;
};

VSOut VSMain(uint id : SV_VertexID) {
    VSOut o;
    // Clockwise winding in D3D11 NDC (+Y up): (-1,-1) -> (-1,3) -> (3,-1)
    float2 p = float2((id >> 1u) * 2.0, (id & 1u) * 2.0);
    // Direct3D NDC has +Y up and UV (0,0) at top-left.
    o.uv = float2(p.x, 1.0 - p.y);
    o.pos = float4(p * 2.0 - 1.0, 0.0, 1.0);
    return o;
}

// ---------- Phase 1 / Capture GPU NV12 Downscale (BT.709 TV range) ----------

cbuffer DownscaleParams : register(b0) {
    float4 u_crop; // xy = offset, zw = size in normalized 0..1 UVs
};

Texture2D u_srcTex : register(t0);
SamplerState u_linSamp : register(s0);

float PSDownscaleY(VSOut i) : SV_Target {
    float2 uv = u_crop.xy + i.uv * u_crop.zw;
    float3 rgb = u_srcTex.SampleLevel(u_linSamp, uv, 0.0).rgb;
    float y = (16.0 / 255.0) + dot(rgb, float3(0.18258588, 0.61423059, 0.06200706));
    return clamp(y, 16.0 / 255.0, 235.0 / 255.0);
}

float2 PSDownscaleUV(VSOut i) : SV_Target {
    float2 uv = u_crop.xy + i.uv * u_crop.zw;
    float3 rgb = u_srcTex.SampleLevel(u_linSamp, uv, 0.0).rgb;
    float cb = (128.0 / 255.0) + dot(rgb, float3(-0.10064373, -0.33857195, 0.43921569));
    float cr = (128.0 / 255.0) + dot(rgb, float3( 0.43921569, -0.39894216, -0.04027352));
    return clamp(float2(cb, cr), 16.0 / 255.0, 240.0 / 255.0);
}

// ---------- Phase 2: Full-scene compositor (direct NV12 -> RGB, mirrors optics.ts COMPOSE_FRAGMENT) ----------

cbuffer ComposeParams : register(b0) {
    float2 u_out;
    float2 u_screenSize;

    float4 u_content;
    float4 u_view;
    float4 u_opens;
    float4 u_closes;

    float4 u_optics;      // x: radius, y: scale, z: lod, w: crispness
    float4 u_mode;        // x: samples, y: covered, z: backdropMode, w: darken

    float4 u_bgRgb;
    float4 u_gradFrom;
    float4 u_gradTo;
    float4 u_wallBase;
    float4 u_wallPos[4];  // x, y, rx, ry
    float4 u_wallCol[4];  // r, g, b, active

    float4 u_shadowColor; // r, g, b, alpha
    float4 u_shadowParams;// x: blurPx, y: offsetYPx

    float4 u_camRect;
    float4 u_camUv;
    float4 u_camBorderColor; // r, g, b, alpha
    float4 u_camParams;      // x: active, y: radius, z: mirror, w: borderPx
    float4 u_camExtra;       // x: shadowAlpha, y: lod

    float4 u_clickColor;     // r, g, b, count
    float4 u_clicks[4];      // x, y, radius, alpha

    float4 u_cursorAM;       // ax, ay, mx, my
    float4 u_cursorBSize;    // bx, by, size, steps
    float4 u_cursorTrail;    // firstLen, totalLen, 0, 0
};

Texture2D<float>  u_screenY  : register(t0);
Texture2D<float2> u_screenUV : register(t1);
Texture2D<float>  u_camY     : register(t2);
Texture2D<float2> u_camUV    : register(t3);
SamplerState u_mipSamp : register(s0);

static const float SHARPNESS = 1.10;

float3 yuvToRgb(float y, float2 uv) {
    float l = 1.16438356 * (y - (16.0 / 255.0));
    float cb = uv.x - (128.0 / 255.0);
    float cr = uv.y - (128.0 / 255.0);
    return saturate(float3(
        l + 1.79274107 * cr,
        l - 0.21324861 * cb - 0.53290933 * cr,
        l + 2.11240179 * cb
    ));
}

float3 sampleScreenUv(float2 uv) {
    float y = u_screenY.SampleLevel(u_mipSamp, uv, 0.0);
    float2 c = u_screenUV.SampleLevel(u_mipSamp, uv, 0.0);
    return yuvToRgb(y, c);
}

float3 plainSample(float2 p) {
    return sampleScreenUv(p / u_screenSize);
}

float2 wInner(float a) {
    float a2 = a * a;
    return float2((1.5 * a - 2.5) * a2 + 1.0, (3.0 * a * a2 - 6.0 * a2 + 4.0) * (1.0 / 6.0));
}

float2 wOuter(float a) {
    float t = 2.0 - a;
    return float2(((-0.5 * a + 2.5) * a - 4.0) * a + 2.0, t * t * t * (1.0 / 6.0));
}

float3 crispSample(float2 p) {
    float2 base = floor(p - 0.5);
    float2 f = p - 0.5 - base;
    float2 wx0 = wOuter(1.0 + f.x);
    float2 wx1 = wInner(f.x);
    float2 wx2 = wInner(1.0 - f.x);
    float2 wx3 = wOuter(2.0 - f.x);
    float2 wy0 = wOuter(1.0 + f.y);
    float2 wy1 = wInner(f.y);
    float2 wy2 = wInner(1.0 - f.y);
    float2 wy3 = wOuter(2.0 - f.y);
    int2 last = int2(u_screenSize) - 1;
    int2 b = int2(base);
    int x0 = clamp(b.x - 1, 0, last.x);
    int x1 = clamp(b.x,     0, last.x);
    int x2 = clamp(b.x + 1, 0, last.x);
    int x3 = clamp(b.x + 2, 0, last.x);
    int y0 = clamp(b.y - 1, 0, last.y);
    int y1 = clamp(b.y,     0, last.y);
    int y2 = clamp(b.y + 1, 0, last.y);
    int y3 = clamp(b.y + 2, 0, last.y);

    float c0 = u_screenY.Load(int3(x0, y0, 0));
    float c1 = u_screenY.Load(int3(x1, y0, 0));
    float c2 = u_screenY.Load(int3(x2, y0, 0));
    float c3 = u_screenY.Load(int3(x3, y0, 0));
    float curve = (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy0.x;
    float broad = (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy0.y;

    c0 = u_screenY.Load(int3(x0, y1, 0));
    c1 = u_screenY.Load(int3(x1, y1, 0));
    c2 = u_screenY.Load(int3(x2, y1, 0));
    c3 = u_screenY.Load(int3(x3, y1, 0));
    float low = min(c1, c2);
    float high = max(c1, c2);
    curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy1.x;
    broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy1.y;

    c0 = u_screenY.Load(int3(x0, y2, 0));
    c1 = u_screenY.Load(int3(x1, y2, 0));
    c2 = u_screenY.Load(int3(x2, y2, 0));
    c3 = u_screenY.Load(int3(x3, y2, 0));
    low = min(low, min(c1, c2));
    high = max(high, max(c1, c2));
    curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy2.x;
    broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy2.y;

    c0 = u_screenY.Load(int3(x0, y3, 0));
    c1 = u_screenY.Load(int3(x1, y3, 0));
    c2 = u_screenY.Load(int3(x2, y3, 0));
    c3 = u_screenY.Load(int3(x3, y3, 0));
    curve += (c0 * wx0.x + c1 * wx1.x + c2 * wx2.x + c3 * wx3.x) * wy3.x;
    broad += (c0 * wx0.y + c1 * wx1.y + c2 * wx2.y + c3 * wx3.y) * wy3.y;

    float ySharp = clamp(curve + (curve - broad) * SHARPNESS, low, high);
    float2 uvChroma = u_screenUV.SampleLevel(u_mipSamp, p / u_screenSize, 0.0);
    return yuvToRgb(ySharp, uvChroma);
}

float sdRoundBox(float2 p, float4 rect, float rad) {
    float2 halfSize = rect.zw * 0.5;
    float r = min(rad, min(halfSize.x, halfSize.y));
    float2 q = abs(p - (rect.xy + halfSize)) - (halfSize - float2(r, r));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float wallpaperFade(float d) {
    if (d >= 1.0) return 0.0;
    if (d < 0.2) return lerp(1.0, 0.9, d / 0.2);
    if (d < 0.4) return lerp(0.9, 0.65, (d - 0.2) / 0.2);
    if (d < 0.6) return lerp(0.65, 0.35, (d - 0.4) / 0.2);
    if (d < 0.8) return lerp(0.35, 0.11, (d - 0.6) / 0.2);
    return lerp(0.11, 0.0, (d - 0.8) / 0.2);
}

float3 evalBackdrop(float2 outUv) {
    int mode = (int)round(u_mode.z);
    if (mode == 3) {
        float2 off = float2(0.035, 0.035);
        float3 b = (
            sampleScreenUv(outUv) +
            sampleScreenUv(outUv + float2(-off.x, -off.y)) +
            sampleScreenUv(outUv + float2( off.x, -off.y)) +
            sampleScreenUv(outUv + float2(-off.x,  off.y)) +
            sampleScreenUv(outUv + float2( off.x,  off.y))
        ) * 0.2;
        return b * (1.0 - u_mode.w);
    }
    if (mode == 1) {
        float t = saturate(dot(outUv, float2(0.7, 0.7)));
        return lerp(u_gradFrom.rgb, u_gradTo.rgb, t);
    }
    if (mode == 2) {
        float3 col = u_wallBase.rgb;
        [unroll]
        for (int i = 0; i < 4; i++) {
            if (u_wallCol[i].a > 0.5) {
                float2 d = (outUv - u_wallPos[i].xy) / u_wallPos[i].zw;
                float a = wallpaperFade(length(d));
                col = lerp(col, u_wallCol[i].rgb, a);
            }
        }
        return col;
    }
    return u_bgRgb.rgb;
}

float boxShadowAlpha(float2 px, float4 rect, float rad, float blurPx, float offsetY, float alpha) {
    if (alpha <= 0.0 || blurPx <= 0.0) return 0.0;
    float2 sp = px - float2(0.0, offsetY);
    float d = sdRoundBox(sp, rect, rad);
    float sigma = max(1.0, blurPx * 0.5);
    // Smooth Gaussian-like outer shadow approximation for rounded boxes
    float falloff = exp(-0.5 * pow(max(d + sigma * 0.35, 0.0) / sigma, 2.0));
    return saturate(falloff) * alpha;
}

float3 sampleCamUv(float2 uv) {
    float y = u_camY.SampleLevel(u_mipSamp, uv, 0.0);
    float2 c = u_camUV.SampleLevel(u_mipSamp, uv, 0.0);
    return yuvToRgb(y, c);
}

float3 sampleWebcam(float2 px, float4 rect) {
    float2 uv = (px - rect.xy) / rect.zw;
    if (u_camParams.z > 0.5) uv.x = 1.0 - uv.x;
    float2 base = u_camUv.xy + uv * u_camUv.zw;
    if (u_camExtra.y > 0.0) {
        float2 d = (u_camUv.zw / rect.zw) * 0.25;
        return (
            sampleCamUv(base + float2(-d.x, -d.y)) +
            sampleCamUv(base + float2( d.x, -d.y)) +
            sampleCamUv(base + float2(-d.x,  d.y)) +
            sampleCamUv(base + float2( d.x,  d.y))
        ) * 0.25;
    }
    return sampleCamUv(base);
}

// Signed distance to the Zoomies arrow pointer polygon (matches ARROW in scene.ts).
float sdSegmentSq(float2 p, float2 a, float2 b) {
    float2 pa = p - a, ba = b - a;
    float h = saturate(dot(pa, ba) / max(dot(ba, ba), 1e-6));
    float2 d = pa - ba * h;
    return dot(d, d);
}

float sdArrow(float2 p) {
    static const float2 V[7] = {
        float2(0.0,  0.0),
        float2(0.0,  0.84),
        float2(0.20, 0.66),
        float2(0.33, 0.97),
        float2(0.46, 0.915),
        float2(0.33, 0.61),
        float2(0.60, 0.61)
    };
    float d2 = 1e9;
    float s = 1.0;
    [unroll]
    for (int i = 0; i < 7; i++) {
        float2 a = V[i];
        float2 b = V[(i + 1) % 7];
        d2 = min(d2, sdSegmentSq(p, a, b));
        bool c1 = p.y >= a.y;
        bool c2 = p.y < b.y;
        bool c3 = (b.x - a.x) * (p.y - a.y) > (b.y - a.y) * (p.x - a.x);
        if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
    }
    return s * sqrt(d2);
}

float4 sampleCursorAt(float2 px, float2 tip, float size) {
    float2 q = (px - tip) / size;
    if (q.x < -0.25 || q.x > 0.85 || q.y < -0.2 || q.y > 1.2) return float4(0, 0, 0, 0);
    float aa = 1.0 / max(size, 1.0);
    // Drop shadow
    float dShad = sdArrow(q - float2(0.03, 0.07)) - 0.08;
    float aShad = smoothstep(aa * 1.5, -aa * 1.5, dShad) * 0.16;
    // Dark outline + white fill
    float dFill = sdArrow(q);
    float dOut = dFill - 0.055;
    float aOut = smoothstep(aa, -aa, dOut);
    float aFill = smoothstep(aa, -aa, dFill);

    float3 outCol = float3(20.0 / 255.0, 20.0 / 255.0, 22.0 / 255.0);
    float3 fillCol = float3(1.0, 1.0, 1.0);
    // Premultiplied alpha composite: shadow under outline under fill
    float3 rgb = float3(0, 0, 0) * aShad;
    float a = aShad;
    rgb = outCol * aOut + rgb * (1.0 - aOut);
    a = aOut + a * (1.0 - aOut);
    rgb = fillCol * aFill + rgb * (1.0 - aFill);
    a = aFill + a * (1.0 - aFill);
    return float4(rgb, a);
}

float4 PSCompose(VSOut i) : SV_Target {
    float2 px = i.pos.xy;
    float2 outUv = px / u_out;

    float radius = u_optics.x;
    float distContent = sdRoundBox(px, u_content, radius);
    float contentMask = saturate(0.5 - distContent);

    float3 col = float3(0.0, 0.0, 0.0);
    if (contentMask < 1.0) {
        col = evalBackdrop(outUv);
        float shA = boxShadowAlpha(px, u_content, radius, u_shadowParams.x, u_shadowParams.y, u_shadowColor.a);
        col = lerp(col, u_shadowColor.rgb, shA);
    }

    if (contentMask > 0.0) {
        float3 mainCol;
        if (u_mode.y > 0.5) {
            mainCol = sampleWebcam(px, u_content);
        } else {
            float2 at = (px - u_content.xy) / u_content.zw;
            float2 p = u_view.xy + at * u_view.zw;
            int samples = (int)round(u_mode.x);
            float moving = 0.0;
            float2 a = p;
            float2 b = p;
            if (samples > 1) {
                a = u_opens.xy + at * u_opens.zw;
                b = u_closes.xy + at * u_closes.zw;
                moving = smoothstep(0.4, 2.5, distance(a, b) * u_optics.y);
            }
            float3 stillCol = float3(0.0, 0.0, 0.0);
            if (moving < 1.0) {
                if (u_optics.w >= 1.0) {
                    stillCol = crispSample(p);
                } else {
                    stillCol = plainSample(p);
                    if (u_optics.w > 0.0) stillCol = lerp(stillCol, crispSample(p), u_optics.w);
                }
            }
            float3 swept = float3(0.0, 0.0, 0.0);
            if (moving > 0.0) {
                float invN = 1.0 / (float)samples;
                float2 invSize = 1.0 / u_screenSize;
                float2 uvStep = (b - a) * (invN * invSize);
                float2 uv = a * invSize + uvStep * 0.5;
                [loop]
                for (int s = 0; s < samples; s++) {
                    swept += sampleScreenUv(uv);
                    uv += uvStep;
                }
                swept *= invN;
            }
            mainCol = lerp(stillCol, swept, moving);

            int clickCount = (int)round(u_clickColor.w);
            if (clickCount > 0) {
                [unroll]
                for (int ci = 0; ci < 4; ci++) {
                    if (ci < clickCount) {
                        float4 cl = u_clicks[ci];
                        float d = length(px - cl.xy) / cl.z;
                        if (d < 1.0) {
                            float ca = d < 0.55
                                ? lerp(cl.w, cl.w * 0.6, d / 0.55)
                                : lerp(cl.w * 0.6, 0.0, (d - 0.55) / 0.45);
                            mainCol = lerp(mainCol, u_clickColor.rgb, ca);
                        }
                    }
                }
            }

            int cursorSteps = (int)round(u_cursorBSize.w);
            if (cursorSteps > 0) {
                float curSize = u_cursorBSize.z;
                if (cursorSteps == 1) {
                    float4 cur = sampleCursorAt(px, u_cursorAM.zw, curSize);
                    mainCol = cur.rgb + mainCol * (1.0 - cur.a);
                } else {
                    float4 curSum = float4(0, 0, 0, 0);
                    float firstLen = u_cursorTrail.x;
                    float totalLen = u_cursorTrail.y;
                    [loop]
                    for (int si = 0; si < cursorSteps; si++) {
                        float sDist = (((float)si + 0.5) / (float)cursorSteps) * totalLen;
                        float2 cp = sDist < firstLen
                            ? lerp(u_cursorAM.xy, u_cursorAM.zw, sDist / max(1e-6, firstLen))
                            : lerp(u_cursorAM.zw, u_cursorBSize.xy, (sDist - firstLen) / max(1e-6, totalLen - firstLen));
                        curSum += sampleCursorAt(px, cp, curSize);
                    }
                    curSum /= (float)cursorSteps;
                    mainCol = curSum.rgb + mainCol * (1.0 - curSum.a);
                }
            }
        }
        col = lerp(col, mainCol, contentMask);
    }

    // Webcam bubble / side overlay when not covered
    if (u_camParams.x > 0.5 && u_mode.y < 0.5) {
        if (u_camExtra.x > 0.0) {
            float csh = boxShadowAlpha(px, u_camRect, u_camParams.y, u_shadowParams.x * 0.75, u_shadowParams.y * 0.6, u_shadowColor.a * u_camExtra.x);
            col = lerp(col, u_shadowColor.rgb, csh);
        }
        float cDist = sdRoundBox(px, u_camRect, u_camParams.y);
        float cMask = saturate(0.5 - cDist);
        if (cMask > 0.0) {
            float3 camCol = sampleWebcam(px, u_camRect);
            col = lerp(col, camCol, cMask);
            if (u_camParams.w > 0.0 && u_camBorderColor.a > 0.0) {
                float inner = saturate(0.5 - (cDist + u_camParams.w));
                float border = max(0.0, cMask - inner);
                col = lerp(col, u_camBorderColor.rgb, border * u_camBorderColor.a);
            }
        }
    }

    return float4(col, 1.0);
}
