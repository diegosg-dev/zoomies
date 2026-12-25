# Selective Native Windows Helper — Plan

How to push Zoomies' memory footprint well below Electron's floor (~460 MB idle, ~695 MB live) and make it even smoother on low-end Windows PCs **without** rewriting the app or giving up TypeScript/Preact development speed.

## Why hybrid (not a full rewrite, and not Tauri/WebView2)

Measured after the WebGL2 compositor and memory optimizations (`npm run check:load`, 2026-12-25):

| Mode | Avg / Peak RAM | CPU | Processes |
|---|---:|---:|---|
| Start screen (with source picker opened) | 468 / 520 MB | 2.2% | 5 (`GPU+` 153, `browser` 148, `renderer` 88, `ffmpeg` 76, `video_capture` 55) |
| Live for OBS (60 fps) | 695 / 745 MB | 3.6% | 6 (`GPU+` 335, `browser+` 127, `ffmpeg+` 118, `renderer+` 73, `video_capture+` 55, `renderer+` 37) |
| Back on start screen after Live | 519 / 573 MB | 2.7% | 5 (`GPU+` 238, `browser` 107, `renderer` 97, `ffmpeg` 76, `video_capture` 55) |

- **Why not Tauri / WebView2:** Edge WebView2 is still Chromium underneath (GPU + renderer processes). It shrinks the installer and saves ~50–100 MB, not 300+ MB, and trades pinned Electron WebCodecs stability for whatever Edge version each user has installed.
- **Why not a full native rewrite:** The editor preview, timeline UI, and single-pass WebGL2/WebCodecs export (`9.4 s` for `17.4 s` of 1080p60 with webcam = **1.86× realtime**) already share one TypeScript/Preact codebase and are fast to iterate on.
- **Why a small native helper works:** Nearly all remaining idle and live RAM comes from three isolated Windows capture/display boundaries (`desktopCapturer` → `video_capture` 55 MB, start-screen `ffmpeg` 76 MB, and the second Chromium window + FFmpeg/WebCodecs hop for `Zoomies Live` ~300–350 MB). Moving *only* those behind a small standalone binary gives most of the RAM/CPU win while keeping 95% of the app in TypeScript.

## Toolchain & packaging prerequisites

Already verified on this Windows machine:

- **Rust 1.100.1** (`x86_64-pc-windows-gnu`) + **WinLibs `gcc`** are already installed.
- Microsoft's official `windows` crate (`windows-rs`) compiles Win32, DXGI, D3D11, WIC, and WinRT `Windows.Graphics.Capture` directly on `x86_64-pc-windows-gnu` — **no Visual Studio / MSVC install required**.
- Output is a single standalone ~1–2 MB `zoomies-native.exe` with no extra runtime DLLs.
- Package it via `extraResources` in `package.json` (same pattern as `.tools/win/ffmpeg` and `.tools/win/whisper`) and add a `build:native` npm script (`cargo build --release --manifest-path native/Cargo.toml`).

## Phase 1 — Native source thumbnails & start-screen preview

**Goal:** Eliminate the permanent 55 MB `video_capture` utility process, the ~40 MB `browser` thumbnail spike, and the 76 MB start-screen `ffmpeg.exe` (~150 MB saved across the whole session; source picker drops from ~330 ms to ~30 ms).

**Scope (1–2 days, low risk):**
1. Add `native/` Cargo crate producing `zoomies-native.exe` with a simple newline-delimited JSON / length-prefixed binary protocol over stdin/stdout (or named pipe).
2. Implement `list-thumbnails`: given the `hwnd` / `hmonitor` list already fetched by `windowsApi()`, capture small 320×200 thumbnails + 32×32 window icons via Win32 (`PrintWindow` / DXGI / WIC JPEG encode) without touching Electron's `desktopCapturer`.
3. Implement `preview-start` / `preview-stop`: capture the selected monitor or window via `Windows.Graphics.Capture` (WGC) + D3D11 downscale directly on GPU, emit NV12 frames (same `{ width, height, data }` format `LivePictureView` / `PictureScreen` already consume) at 20–24 fps for start screen and 60 fps for live view.
4. Wire into `src/main/capture/backend.ts` and `src/main/capture/livePictures.ts` with automatic fallback to existing `desktopCapturer` / FFmpeg whenever the helper binary is absent or fails (keeps Linux dev and all unit tests untouched).

**Done when:**
- `npm run check:load` shows 0 `video_capture` process and 0 start-screen `ffmpeg` process, with start screen under ~350 MB.
- `npm run check:speed` shows `sources with their pictures` under 80 ms.
- Colors match `src/shared/capture/liveColors.test.ts` (within 2/255) and a still window delivers its first frame in < 500 ms.

## Phase 2 — Native `Zoomies Live` OBS window (Roadmap 4.1)

**Goal:** Push `Zoomies Live` well below Roadmap 4.1's **450 MB** target (from ~695 MB to ~350–400 MB) and near-zero CPU by removing the second Electron renderer (`37–73 MB`), its Chromium WebGL2/DXVA GPU context (~180 MB in `GPU+`), and the `ffmpeg` → FLV → WebCodecs encode/decode hop (`118 MB`).

**Scope (1–2 weeks, medium risk):**
1. **Keep all planning in TypeScript:** `StreamDirector` (`src/shared/stream/director.ts`) and `LiveFace` (`src/shared/stream/face.ts`) stay in the Electron main process (or a lightweight worker) and send tiny ~100-byte per-frame pose updates (`view`, `motionFrom`, `motionTo`, `cursor`, `clicks`, `webcamRect`, `layout`, `style`) over the pipe. Zero duplicated camera/zoom/face logic.
2. **Native WGC + 1 s delay + D3D11 render in `zoomies-native.exe`:**
   - Capture the filmed monitor/window with `Windows.Graphics.Capture` directly into D3D11 textures (cursor excluded).
   - Hold the 1-second delay as a compact hardware-encoded H.264 ring (Media Foundation MFT) or GPU texture ring (memory-bounded) so clicks/zooms still lead by 0.7 s.
   - Open webcam via Media Foundation when enabled, sharing the same 1 s delay.
   - Render one HLSL fragment shader directly mirroring `COMPOSE_FRAGMENT` in `src/shared/render/optics.ts` (crisp bicubic unsharp zoom, directional motion blur, rounded corners, drop shadow, webcam bubble/side/face, clicks, cursor) straight to a borderless Win32 D3D11 swapchain window titled `"Zoomies Live"` placed behind other windows (`SetWindowPos(HWND_BOTTOM)`).
3. Keep Chromium `StreamWindow` as a feature-flagged fallback (`ZOOMIES_NATIVE_LIVE=0`) until verified on Intel, NVIDIA, and AMD GPUs.

**Done when:**
- A 1-frame pixel comparison between the D3D11 HLSL output and WebGL2 `Optics.compose` agrees within a few levels on zoom, motion blur, rounded corners, shadow, cursor, and webcam.
- `npm run check:stream` passes at 60 fps with 1 s delay within 60 ms and Ctrl+Alt aiming intact.
- `npm run check:load` measures Live under **450 MB** peak with no post-Live GPU memory leak.

## What NOT to rewrite natively

- **Editor preview (`src/renderer/player.ts`) & Timeline UI (`src/renderer/*`):** stays in Preact + TypeScript so UI and editing features remain fast to build and test.
- **Export (`src/engine/render.ts`):** already single-pass WebGL2 + zero-copy `VideoFrame` + hardware WebCodecs at ~1.86× realtime (1080p60 with webcam), sharing 100% of its scene/planning code with preview and unit tests.
- **Audio/webcam recording (`src/engine/tracks.ts`):** Chromium's `getUserMedia` / WASAPI loopback stack handles decades of quirky Windows drivers; only revisit if recording RAM itself becomes a bottleneck on 4 GB machines.
