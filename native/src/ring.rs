#![allow(dead_code)]

use crate::protocol::{LiveStyle, PoseUpdate, RectF};
use std::collections::VecDeque;

/// Timestamped entry inside a memory-bounded delay ring.
pub struct RingEntry<T> {
    pub t: f64,
    pub seq: u64,
    pub value: T,
}

/// Memory-bounded 1-second delay buffer matching `DelayedVideo.at(t)` semantics:
/// returns the newest entry with `entry.t <= target_t` while pruning older entries
/// and capping total retained frames so RAM stays bounded even on 4 GB PCs.
pub struct DelayRing<T> {
    entries: VecDeque<RingEntry<T>>,
    max_entries: usize,
    next_seq: u64,
}

impl<T> DelayRing<T> {
    pub fn new(max_entries: usize) -> Self {
        Self {
            entries: VecDeque::with_capacity(max_entries.min(128)),
            max_entries: max_entries.max(2),
            next_seq: 0,
        }
    }

    pub fn push(&mut self, t: f64, value: T) -> u64 {
        self.next_seq += 1;
        let seq = self.next_seq;
        // Drop any out-of-order future entries if clock jumped backwards.
        while let Some(back) = self.entries.back() {
            if back.t > t {
                self.entries.pop_back();
            } else {
                break;
            }
        }
        self.entries.push_back(RingEntry { t, seq, value });
        while self.entries.len() > self.max_entries {
            self.entries.pop_front();
        }
        seq
    }

    /// Prune entries that are strictly older than the frame needed for `target_t`,
    /// always preserving the one entry immediately at or before `target_t` so a still
    /// screen stays visible indefinitely.
    pub fn at(&mut self, target_t: f64) -> Option<&RingEntry<T>> {
        if self.entries.is_empty() {
            return None;
        }
        while self.entries.len() >= 2 && self.entries[1].t <= target_t {
            self.entries.pop_front();
        }
        let first = self.entries.front()?;
        if first.t <= target_t {
            Some(first)
        } else {
            None
        }
    }

    /// Same as `at`, but falls back to the earliest available frame when the stream
    /// is still filling its first second so the OBS window shows immediately instead
    /// of a blank black screen during startup.
    pub fn at_or_earliest(&mut self, target_t: f64) -> Option<&RingEntry<T>> {
        if self.entries.is_empty() {
            return None;
        }
        while self.entries.len() >= 2 && self.entries[1].t <= target_t {
            self.entries.pop_front();
        }
        self.entries.front()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

/// Compact LZ4-compressed NV12 frame stored inside the 1-second delay ring.
/// Screen frames typically compress 10:1–35:1 at >1.5 GB/s, keeping 60 delayed 1080p
/// frames around 10–40 MB RAM instead of ~500 MB raw BGRA.
pub struct CompressedNv12 {
    pub width: u32,
    pub height: u32,
    pub hash: u64,
    pub lz4: Vec<u8>,
}

impl CompressedNv12 {
    pub fn compress(width: u32, height: u32, nv12: &[u8], hash: u64) -> Self {
        Self {
            width,
            height,
            hash,
            lz4: lz4_flex::block::compress(nv12),
        }
    }

    /// Compress into a caller-owned reusable scratch buffer to avoid allocating and
    /// shrinking a 1.4–3.1 MB temporary Vec on every captured frame.
    pub fn compress_with_scratch(
        width: u32,
        height: u32,
        nv12: &[u8],
        hash: u64,
        scratch: &mut Vec<u8>,
    ) -> Self {
        let max_len = lz4_flex::block::get_maximum_output_size(nv12.len());
        if scratch.len() < max_len {
            scratch.resize(max_len, 0);
        }
        let n = lz4_flex::block::compress_into(nv12, scratch).unwrap_or(0);
        Self {
            width,
            height,
            hash,
            lz4: scratch[..n].to_vec(),
        }
    }

    pub fn decompress_into(&self, out: &mut Vec<u8>) -> Result<(), String> {
        let expected = (self.width as usize) * (self.height as usize) * 3 / 2;
        out.resize(expected, 0);
        let n = lz4_flex::block::decompress_into(&self.lz4, out)
            .map_err(|e| format!("lz4 decompress: {e}"))?;
        if n != expected {
            return Err(format!("lz4 size mismatch: got {n}, expected {expected}"));
        }
        Ok(())
    }
}

/// Fast 64-bit FNV-1a sampled/full hash to skip identical screen frames (matching `mpdecimate`).
pub fn fast_frame_hash(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    // Process 8 bytes at a time for speed (~4 GB/s in release mode).
    let chunks = bytes.chunks_exact(8);
    let rem = chunks.remainder();
    for c in chunks {
        let v = u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
        h ^= v;
        h = h.wrapping_mul(0x100000001b3);
    }
    for &b in rem {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Convert packed BGRA (`width * height * 4`, row stride `row_pitch` bytes) to
/// BT.709 limited-range (TV range: Y 16..235, UV 16..240) NV12, matching
/// `src/shared/capture/liveColors.test.ts` within <= 2/255.
pub fn bgra_to_nv12_bt709_tv(
    bgra: &[u8],
    row_pitch: usize,
    width: usize,
    height: usize,
    nv12: &mut [u8],
) {
    debug_assert!(width % 2 == 0 && height % 2 == 0);
    let y_size = width * height;
    debug_assert!(nv12.len() >= y_size + y_size / 2);
    let (y_plane, uv_plane) = nv12.split_at_mut(y_size);

    for by in (0..height).step_by(2) {
        let row0 = &bgra[by * row_pitch..by * row_pitch + width * 4];
        let row1 = &bgra[(by + 1) * row_pitch..(by + 1) * row_pitch + width * 4];
        let (y0_out, y1_out) = y_plane[by * width..(by + 2) * width].split_at_mut(width);
        let uv_out = &mut uv_plane[(by / 2) * width..(by / 2 + 1) * width];

        for bx in (0..width).step_by(2) {
            let i0 = bx * 4;
            let i1 = i0 + 4;

            let b00 = row0[i0] as i32;
            let g00 = row0[i0 + 1] as i32;
            let r00 = row0[i0 + 2] as i32;

            let b01 = row0[i1] as i32;
            let g01 = row0[i1 + 1] as i32;
            let r01 = row0[i1 + 2] as i32;

            let b10 = row1[i0] as i32;
            let g10 = row1[i0 + 1] as i32;
            let r10 = row1[i0 + 2] as i32;

            let b11 = row1[i1] as i32;
            let g11 = row1[i1 + 1] as i32;
            let r11 = row1[i1 + 2] as i32;

            // BT.709 studio-swing Y: 16 + (0.182586*R + 0.614231*G + 0.062007*B)
            y0_out[bx] = (((11966 * r00 + 40254 * g00 + 4064 * b00 + 32768) >> 16) + 16).clamp(16, 235) as u8;
            y0_out[bx + 1] = (((11966 * r01 + 40254 * g01 + 4064 * b01 + 32768) >> 16) + 16).clamp(16, 235) as u8;
            y1_out[bx] = (((11966 * r10 + 40254 * g10 + 4064 * b10 + 32768) >> 16) + 16).clamp(16, 235) as u8;
            y1_out[bx + 1] = (((11966 * r11 + 40254 * g11 + 4064 * b11 + 32768) >> 16) + 16).clamp(16, 235) as u8;

            // 2x2 averaged RGB for chroma subsampling
            let r = (r00 + r01 + r10 + r11 + 2) >> 2;
            let g = (g00 + g01 + g10 + g11 + 2) >> 2;
            let b = (b00 + b01 + b10 + b11 + 2) >> 2;

            // BT.709 studio-swing Cb / Cr: 128 + ...
            let u = (((-6596 * r - 22189 * g + 28784 * b + 32768) >> 16) + 128).clamp(16, 240) as u8;
            let v = (((28784 * r - 26145 * g - 2639 * b + 32768) >> 16) + 128).clamp(16, 240) as u8;
            uv_out[bx] = u;
            uv_out[bx + 1] = v;
        }
    }
}

/// Longest corner travel during shutter open (identical to `sweep()` in `src/shared/render/optics.ts`).
pub fn sweep_px(view: RectF, from: RectF, to: RectF, out_w: f32) -> f32 {
    if view.w <= 0.0 {
        return 0.0;
    }
    let scale = out_w / view.w;
    let mut most = 0.0f32;
    for x in [0.0f32, 1.0] {
        for y in [0.0f32, 1.0] {
            let dx = (to.x + x * to.w) - (from.x + x * from.w);
            let dy = (to.y + y * to.h) - (from.y + y * from.h);
            most = most.max(dx.hypot(dy));
        }
    }
    most * scale
}

/// 16-byte aligned HLSL constant buffer matching `cbuffer ComposeParams` in `shader.hlsl`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct ComposeConstants {
    pub out_size: [f32; 2],
    pub screen_size: [f32; 2],

    pub content: [f32; 4],
    pub view: [f32; 4],
    pub opens: [f32; 4],
    pub closes: [f32; 4],

    // x: radius, y: scale, z: lod, w: crispness
    pub optics_params: [f32; 4],
    // x: samples (f32), y: covered, z: backdrop_mode (0=solid,1=grad,2=wall,3=blur), w: darken
    pub mode_params: [f32; 4],

    pub bg_rgb: [f32; 4],
    pub grad_from: [f32; 4],
    pub grad_to: [f32; 4],
    pub wall_base: [f32; 4],
    // 4 wallpaper lights: pos_rad = (x, y, rx, ry), color = (r, g, b, active)
    pub wall_pos: [[f32; 4]; 4],
    pub wall_col: [[f32; 4]; 4],

    // shadow: rgb + alpha, params: (blur, offsetY, 0, 0)
    pub shadow_color: [f32; 4],
    pub shadow_params: [f32; 4],

    // webcam
    pub cam_rect: [f32; 4],
    pub cam_uv: [f32; 4],
    pub cam_border_color: [f32; 4],
    // x: active, y: radius, z: mirror, w: border_px
    pub cam_params: [f32; 4],
    // x: shadow_alpha, y: lod, z: 0, w: 0
    pub cam_extra: [f32; 4],

    // clicks: up to 4
    pub click_color: [f32; 4], // xyz = rgb, w = count
    pub clicks: [[f32; 4]; 4],

    // cursor
    // x: a.x, y: a.y, z: m.x, w: m.y
    pub cursor_am: [f32; 4],
    // x: b.x, y: b.y, z: size, w: steps (0 = hidden)
    pub cursor_b_size: [f32; 4],
    // x: first_len, y: total_len, z: 0, w: 0
    pub cursor_trail: [f32; 4],
}

const STEP_PX: f32 = 1.5;
const MAX_SAMPLES: f32 = 40.0;
const POINTER_STEP_PX: f32 = 2.0;

pub fn build_compose_constants(
    out_w: u32,
    out_h: u32,
    tex_w: u32,
    tex_h: u32,
    style: &LiveStyle,
    pose: &PoseUpdate,
    has_webcam_tex: bool,
) -> ComposeConstants {
    let sx = if pose.screen_width > 0.0 { tex_w as f32 / pose.screen_width } else { 1.0 };
    let sy = if pose.screen_height > 0.0 { tex_h as f32 / pose.screen_height } else { 1.0 };
    let scale_rect = |r: RectF| RectF {
        x: r.x * sx,
        y: r.y * sy,
        w: (r.w * sx).max(1.0),
        h: (r.h * sy).max(1.0),
    };
    let view = scale_rect(pose.view);
    let opens = scale_rect(pose.opens);
    let closes = scale_rect(pose.closes);

    let zoom_scale = pose.content.w / view.w.max(1.0);
    let lod = if zoom_scale < 0.7 { -zoom_scale.log2() } else { 0.0 };
    let u = ((zoom_scale - 1.0) / 0.35).clamp(0.0, 1.0);
    let crispness = u * u * (3.0 - 2.0 * u);
    let samples = (sweep_px(view, opens, closes, pose.content.w) / STEP_PX)
        .ceil()
        .clamp(1.0, MAX_SAMPLES);

    let mut wall_pos = [[0.0f32; 4]; 4];
    let mut wall_col = [[0.0f32; 4]; 4];
    for (i, l) in style.wallpaper_lights.iter().take(4).enumerate() {
        wall_pos[i] = [l.x, l.y, l.rx.max(0.001), l.ry.max(0.001)];
        wall_col[i] = [l.r, l.g, l.b, 1.0];
    }

    let (cam_active, cam_rect, cam_uv, cam_radius, cam_mirror, cam_border_px, cam_border_a, cam_shadow_a, cam_lod) =
        if has_webcam_tex {
            if let Some(ref w) = pose.webcam {
                let shrink = if w.uv.h > 0.0 { w.rect.h / (w.uv.h * 720.0) } else { 1.0 };
                let clod = if shrink < 0.5 { 1.0 } else { 0.0 };
                (
                    1.0,
                    [w.rect.x, w.rect.y, w.rect.w, w.rect.h],
                    [w.uv.x, w.uv.y, w.uv.w, w.uv.h],
                    w.radius,
                    if w.mirror { 1.0 } else { 0.0 },
                    w.border_px,
                    w.border_alpha,
                    w.shadow_alpha,
                    clod,
                )
            } else {
                (0.0, [0.0; 4], [0.0, 0.0, 1.0, 1.0], 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
            }
        } else {
            (0.0, [0.0; 4], [0.0, 0.0, 1.0, 1.0], 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
        };

    let mut clicks = [[0.0f32; 4]; 4];
    let click_count = pose.clicks.len().min(4);
    for (i, cl) in pose.clicks.iter().take(4).enumerate() {
        clicks[i] = [cl.x, cl.y, cl.radius.max(1.0), cl.alpha];
    }

    let (cursor_am, cursor_b_size, cursor_trail) = if let Some(ref cur) = pose.cursor {
        if cur.visible && cur.size > 0.5 {
            let first = (cur.m[0] - cur.a[0]).hypot(cur.m[1] - cur.a[1]);
            let total = first + (cur.b[0] - cur.m[0]).hypot(cur.b[1] - cur.m[1]);
            let steps = if total < POINTER_STEP_PX {
                1.0
            } else {
                (total / POINTER_STEP_PX).ceil().clamp(1.0, 31.0)
            };
            (
                [cur.a[0], cur.a[1], cur.m[0], cur.m[1]],
                [cur.b[0], cur.b[1], cur.size, steps],
                [first, total, 0.0, 0.0],
            )
        } else {
            ([0.0; 4], [0.0; 4], [0.0; 4])
        }
    } else {
        ([0.0; 4], [0.0; 4], [0.0; 4])
    };

    ComposeConstants {
        out_size: [out_w as f32, out_h as f32],
        screen_size: [tex_w.max(1) as f32, tex_h.max(1) as f32],
        content: [pose.content.x, pose.content.y, pose.content.w.max(1.0), pose.content.h.max(1.0)],
        view: [view.x, view.y, view.w, view.h],
        opens: [opens.x, opens.y, opens.w, opens.h],
        closes: [closes.x, closes.y, closes.w, closes.h],
        optics_params: [pose.radius, zoom_scale, lod, crispness],
        mode_params: [
            samples,
            if pose.covered && has_webcam_tex { 1.0 } else { 0.0 },
            style.backdrop_mode as f32,
            style.backdrop_darken,
        ],
        bg_rgb: [style.bg_rgb[0], style.bg_rgb[1], style.bg_rgb[2], 1.0],
        grad_from: [style.grad_from[0], style.grad_from[1], style.grad_from[2], 1.0],
        grad_to: [style.grad_to[0], style.grad_to[1], style.grad_to[2], 1.0],
        wall_base: [style.wallpaper_base[0], style.wallpaper_base[1], style.wallpaper_base[2], 1.0],
        wall_pos,
        wall_col,
        shadow_color: [style.shadow_rgb[0], style.shadow_rgb[1], style.shadow_rgb[2], style.shadow_alpha],
        shadow_params: [style.shadow_blur_px, style.shadow_offset_y_px, 0.0, 0.0],
        cam_rect,
        cam_uv,
        cam_border_color: [
            style.webcam_border_rgb[0],
            style.webcam_border_rgb[1],
            style.webcam_border_rgb[2],
            cam_border_a,
        ],
        cam_params: [cam_active, cam_radius, cam_mirror, cam_border_px],
        cam_extra: [cam_shadow_a, cam_lod, 0.0, 0.0],
        click_color: [style.click_rgb[0], style.click_rgb[1], style.click_rgb[2], click_count as f32],
        clicks,
        cursor_am,
        cursor_b_size,
        cursor_trail,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_nv12_pixel(d: &[u8], width: usize, height: usize, x: usize, y: usize) -> [f64; 3] {
        let at = width * height + (y >> 1) * width + (x & !1);
        let l = 1.164 * (d[y * width + x] as f64 - 16.0);
        let u = d[at] as f64 - 128.0;
        let v = d[at + 1] as f64 - 128.0;
        [
            (l + 1.793 * v).clamp(0.0, 255.0),
            (l - 0.213 * u - 0.533 * v).clamp(0.0, 255.0),
            (l + 2.112 * u).clamp(0.0, 255.0),
        ]
    }

    #[test]
    fn bgra_to_nv12_matches_live_colors_test() {
        let cases = [
            ("red", 255u8, 0u8, 0u8),
            ("lime", 0, 255, 0),
            ("blue", 0, 0, 255),
            ("yellow", 255, 255, 0),
            ("gray", 128, 128, 128),
        ];
        let (w, h) = (32, 16);
        let mut bgra = vec![0u8; w * h * 4];
        let mut nv12 = vec![0u8; w * h * 3 / 2];

        for (name, r, g, b) in cases {
            for px in bgra.chunks_exact_mut(4) {
                px[0] = b;
                px[1] = g;
                px[2] = r;
                px[3] = 255;
            }
            bgra_to_nv12_bt709_tv(&bgra, w * 4, w, h, &mut nv12);
            for y in [0, 6, h - 2] {
                for x in [0, 14, w - 2] {
                    let got = decode_nv12_pixel(&nv12, w, h, x, y);
                    let exp = [r as f64, g as f64, b as f64];
                    for c in 0..3 {
                        assert!(
                            (got[c] - exp[c]).abs() < 3.0,
                            "{name} channel {c} at ({x},{y}): got={} exp={}",
                            got[c],
                            exp[c]
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn delay_ring_holds_still_frame_and_bounds_memory() {
        let mut ring = DelayRing::new(4);
        for i in 0..10 {
            ring.push(i as f64 * 0.1, i);
        }
        assert_eq!(ring.len(), 4); // bounded to max_entries (0.6, 0.7, 0.8, 0.9)
        assert!(ring.at(0.5).is_none());
        assert_eq!(ring.at(0.75).unwrap().value, 7);
        // Even much later, still screen stays on the last frame (9)
        assert_eq!(ring.at(5.0).unwrap().value, 9);
    }

    #[test]
    fn lz4_nv12_round_trip() {
        let (w, h) = (64, 36);
        let mut raw = vec![128u8; (w * h * 3 / 2) as usize];
        for i in 0..(w * h) as usize {
            raw[i] = ((i % 200) + 16) as u8;
        }
        let c = CompressedNv12::compress(w, h, &raw, fast_frame_hash(&raw));
        assert!(c.lz4.len() < raw.len() / 2);
        let mut out = Vec::new();
        c.decompress_into(&mut out).unwrap();
        assert_eq!(out, raw);
    }

    #[test]
    fn compose_constants_alignment() {
        assert_eq!(std::mem::size_of::<ComposeConstants>() % 16, 0);
    }
}
