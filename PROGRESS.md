# Zoomies — progress log

Nightly job file: kept on the server (with `COMMON.md`).
Repo: this folder. Remote added 2026-12-23 at Diego's explicit request
("init a repo push to main", overriding the local-only rule for this push):
`origin` = https://github.com/diegosg-dev/zoomies (public since 2026-12-29). All history was
rewritten to the account noreply email (234304475+diegosg-dev@users.noreply.github.com)
because GitHub blocked the push under email-privacy restrictions; commit hashes
changed accordingly. Repo-local `user.email` is set to the noreply address so
future commits (including nightly runs) push cleanly. Nightly runs still commit
locally only per the job file — they do NOT auto-push unless the job file changes.

## Run 1 — 2026-12-23 (first run)

- Scaffold: Electron + strict TypeScript + Vite (electron-vite) + Vitest, all green
  (typecheck, build of main/preload/renderer, tests). `LICENSES.md` lists all 88
  dependency licenses. Dev ffmpeg (full static build) is bootstrapped into
  gitignored `.tools/` by `scripts/ensure-ffmpeg.mjs` (runs automatically before
  `npm test`), because the `ffmpeg` on PATH here is a minimal build without
  lavfi/libx264/mp4.
- Milestone 1 done:
  - Recording format: a recording is a folder with `recording.json` (manifest),
    `events.json` (moves/clicks/scrolls/window bounds/typing-markers on the video
    clock), `project.json` (all edits; raw recording never altered), `video.mp4`
    with no cursor and no audio, separate `mic.wav` / `system.wav`, optional
    `webcam.mp4`. Privacy enforced in code: validation rejects any key-content
    field; `typing` events may carry only `t` and `type`.
  - Test-recording generator (`src/shared/generator/`): deterministic scripted
    scene (seeded) + one ffmpeg pass producing the whole folder. Windows capture
    stays behind `src/shared/capture/capture.ts` with a fake recorder that
    produces exactly this format.
  - Zoom planner (`src/shared/planner/zoomPlanner.ts`): pure function, events in
    → camera path (keyframes) out; `cameraAt(t)` samples it. Groups nearby clicks,
    zooms in just before the action, holds, follows the mouse gently (EMA),
    zooms out when idle. Rules tested: grouping, anticipation, min ~1 s zoom,
    never outside the screen (corner + random cases), continuity/no jitter,
    gentle follow, ends at full screen.
- Checked: 28/28 tests pass (incl. a real-ffmpeg integration test that generates a
  640x360 recording and probes it), typecheck clean, build clean. Sample
  recording `recordings/sample-01` (1920x1080, 12 s, seed 11) generated and its
  frames inspected: video clock, window overlays and no-cursor all correct;
  `camera.json` planned (3 zoom segments from 4 scripted clicks).
- Known problems / edges: a zoom that would run into the last 0.35 s of the video
  is compressed so the path still ends at full screen. Windows capture untested —
  see `TRY-ON-WINDOWS.md`.

## Run 1 (continued) — milestone 2

- Renderer (`src/shared/render/frameRenderer.ts`): pure `renderFrame(input,
  cameraPath, t, cursor)` — background, padding, rounded corners, soft shadow,
  camera-cropped content (bilinear), click ripple, enlarged smoothed cursor.
  Zoom gets a small damped-spring overshoot (`renderZoom`, clamped >= 1 so the
  rect never leaves the screen). Preview and export both call this one renderer.
- Export (`src/shared/render/export.ts`): decodes raw video once, renders every
  frame, pipes into a single ffmpeg encode with mic+system audio mixed (amix).
  Flat memory: one input + one output frame.
- Checked: 42/42 tests pass (new: cursor smoothing, identity/crop mapping,
  padding/background, corner mask, shadow, cursor draw, click ring, spring
  bounds, plus a real end-to-end export test that probes the MP4), typecheck and
  build clean. Sample `recordings/sample-02/export.mp4` (1280x720, 8 s, 24 fps,
  192 frames) made from a generated recording; frames at t=2.2 (zoomed),
  t=4.2 (idle, full screen) and t=5.5 (zoomed + click ripple) inspected and
  correct; audio stream present, duration 8.00 s.
- Known problems: export renders ~3.4 fps at 720p (56 s for an 8 s clip) — the
  per-pixel JS loop is the bottleneck; milestone 10 is the speed milestone.
  Webcam overlay not rendered yet (milestone 8).

## Run 1 (continued) — milestone 3

- Desktop app flow: Electron main with typed IPC + preload bridge
  (`src/shared/ipc.ts`), renderer record screen driven by a pure, tested state
  machine (`src/shared/recorder/uiState.ts`): source picker, mic/system/webcam
  toggles, 3-2-1 countdown, record, stop button + global shortcut
  (Ctrl+Shift+X), error surface, recordings list.
- Crash-safe session (`src/shared/recorder/session.ts`): `start` writes a
  partial folder immediately (manifest `status: 'recording'`); `stop` clears
  active state before finalizing; `findRecoverableRecordings` lists partials
  after a crash; `markRecordingComplete` recovers them. Recording manifest now
  carries `status`.
- Capture backend interface (`src/shared/capture/capture.ts`): `listSources` +
  `createRecorder`; fake backend (fake screen/window sources, partial-on-start,
  generated recording on stop) drives the app on this headless machine and all
  tests. Real Windows backend is a loud stub (`src/main/windowsBackend.ts`) —
  see `TRY-ON-WINDOWS.md`, which now lists exactly what to implement and try.
- Generator fix: scripted events are clamped into the recording duration (short
  recordings no longer fail validation); generator respects mic/systemAudio off.
- Checked: 52/52 tests pass (new: fake backend partial/complete cycle, session
  start/stop/recovery/double-start guards, UI state machine incl. countdown and
  error paths), typecheck clean, build clean (main/preload/renderer). The app
  itself was not launched here (no display); the UI logic is covered by the
  reducer tests and the session tests use the real fake backend end to end.
- Known problems: live Windows capture unimplemented (by design, see
  TRY-ON-WINDOWS.md); recovery marks a partial complete without verifying media
  files exist; renderer UI not yet visually reviewed.

## Run 1 (continued) — milestone 4

- Windows portable zip built ON THIS LINUX MACHINE with electron-builder 26
  (`npm run dist:win`): `dist/Zoomies-0.1.0-win.zip` (153 MB, gitignored).
  Verified structurally: `Zoomies.exe` is a PE32+ x86-64 Windows GUI binary and
  `resources/app.asar` contains exactly the built app (out/main, out/preload,
  out/renderer). No wine was needed (electron-builder 26 edits exe resources in
  pure JS); the Windows Electron binary downloaded fine from GitHub.
- Caveats: the exe is UNSIGNED (no certificate — SmartScreen will warn on
  Windows), default Electron icon, and the app was not run on Windows (impossible
  here); the capture backend inside it is still the loud stub, so recording on
  Windows currently fails with the TRY-ON-WINDOWS.md message. Runtime check on a
  real Windows machine is the next thing to try.

## Design pass — 2026-12-23 (direct user request: "much more like Screen Studio,
## elegant, professional, reliable" — own name/artwork/copy kept, per job rules)

- Direction: calm, exact, cinematic; world = dark editing suite (cool graphite
  ramp, one warm amber accent, red only for record/stop/error); moments = the
  tactile record button (red core morphs to a stop square) and the exported
  video's blurred backdrop; signature = tally-light dot + keycap shortcut hints.
- App UI rebuilt ([src/renderer/styles.css](src/renderer/styles.css),
  [main.ts](src/renderer/main.ts), [icons.ts](src/renderer/icons.ts)): source
  radio cards, iOS-style switches, 64px record button, countdown ring, tally-dot
  recording bar, keycaps, lucide-style line icons (no emoji), 4px spacing grid,
  nested radii, three text roles, tabular numbers, named transitions with a
  custom ease-out, press scale 0.97, focus rings, reduced-motion support.
- Export look upgraded ([frameRenderer.ts](src/shared/render/frameRenderer.ts)):
  signature blurred+darkened backdrop behind the rounded video (project.json
  `background.backdrop: 'blur' | 'solid'`, applied at export via
  [style.ts](src/shared/render/style.ts)), soft radial click glow instead of a
  hard ring, cursor drop shadow. Sample re-exported and frames inspected.
- App is now end-to-end usable: per-recording "Export MP4" button with live
  progress bar, "Exported" state + reveal-in-folder (new IPC
  `export:start` / `export:progress` / `export:reveal`).
- Checked: 57/57 tests pass (new: blur backdrop, click glow falloff,
  styleFromProject/hexToRgb), typecheck and build clean; UI preview rendered and
  reviewed (switch sibling-selector bug found and fixed).

## Run 1 (continued) — milestone 6: automatic silence cutting (+ overnight setup)

- User directive: keep iterating for hours while he sleeps; subagents allowed
  (max 2 at a time), "Neon" for advice. Setup: added a second scheduled task
  "Zoomies overnight iteration (Mistral)" every 2 h (bound to this thread, fresh
  session) alongside the daily 23:00 run; spawned 2 children (M9 vertical
  planner implementation on mistral-large-4-0; Neon = Antigravity gemini-4-neon
  design/reliability review for M5/M6 — Neon exists as an Antigravity model).
- Silence cutting ([src/shared/audio/silence.ts](src/shared/audio/silence.ts)):
  pure detector (adaptive threshold = noise floor + 12 dB capped at -32 dBFS,
  30 ms frames / 10 ms hop), merges pauses < 0.3 s apart, ignores pauses < 0.4 s,
  pads cuts (0.12 s in / 0.2 s out) so words are not clipped, edge guards
  (0.25 s), and a safety that refuses to cut > 50% of the recording.
  `makeTimelineMap` maps old<->new time; export remaps frames/camera/cursor to
  the new timeline and cuts every audio track with identical atrim+concat
  ranges, so A/V stay in sync. Enabled by default via project.json
  `cutSilences` (override per export); result reports `timeSavedSec`.
- Checked: 68/68 tests pass (new: detector rules incl. continuous-tone and
  over-cut safety, timeline round-trips, end-to-end export test with a real
  gapped mic track), typecheck and build clean. Demo on recordings/sample-03
  (10 s with 4 s of pauses): full export 10.00 s -> cut export 6.71 s, 3.31 s
  (33%) saved, audio present.

## Run 1 (continued) — milestone 9: vertical Shorts version (wired end to end)

- Child agent (mistral-large-4-0, shared checkout) delivered the pure planner
  in new files only: [src/shared/planner/verticalPlanner.ts](src/shared/planner/verticalPlanner.ts)
  (`portraitRect` — portrait-aspect visible rect clamped on-screen;
  `planVerticalCamera` — re-centers a landscape camera path for portrait crop).
  Its 6 tests pass; reviewed and accepted.
- Wired into export: `ExportOptions.aspect: '9:16'` produces a portrait MP4
  (even dimensions for h264), `RenderOptions.viewAspect` makes renderFrame use
  the portrait visible rect (blur backdrop, cursor, click glow all follow),
  camera path re-centered via planVerticalCamera. New tests: portrait view
  mapping in renderFrame, vertical export probe (dims/aspect/audio/duration).
- Checked: 76/76 tests pass, typecheck and build clean. Demo:
  recordings/sample-02/export-vertical.mp4 (406x720, 192 frames) — frames
  inspected: portrait card with blurred backdrop, cursor, zoom follows action.

## Run 1 (continued) — Neon review (gemini-4-neon via Antigravity) + reliability fixes

- Neon (read-only child) reviewed the codebase for M5/M6. Applied now:
  1. Cursor outline bug (real): outline polygon scaled around screen origin
     instead of the cursor tip — fixed in drawPolygon; verified visually
     (zoomed frame: outline hugs the arrow, shadow + click glow correct).
  2. Mask + shadow blur were recomputed every frame — now cached per style
     (maskCache), a real export-speed win.
  3. amix gain halving — added normalize=0 and duration=longest on both mixes.
  4. Odd output dimensions could break libx264/yuv420p — all outputs now forced
     even (landscape and vertical).
  5. Cut points quantized to the output frame grid so audio trims and video
     frames share boundaries (no half-frame drift per cut).
  6. encoder.stdin EPIPE guard added.
- Deferred to overnight runs (logged for M5/M10): stream decoder stdout instead
  of the raw-RGBA temp file (~15 GB/min at 1080p30 — disk risk on long
  recordings; toOld is monotonic so sequential streaming works with cuts);
  10-15 ms crossfades at audio splices; SNR/no-mic guards for silence cutting;
  M5 UX guidance (keep player mounted, targeted DOM updates, blur+solid
  combined background control, zoom pills with clamped drag, zoom-strength
  slider scaling only non-overridden zooms, 1-click reset); followEma
  dt-normalization; concurrent-export guard; ffmpeg discovery inside packaged
  asar. 76/76 tests still green after all fixes; typecheck/build clean.

## Release v0.2.0 — 2026-12-23 (user request: "cut a release so i can install it")

- GitHub release published: https://github.com/diegosg-dev/zoomies/releases/tag/v0.2.0
  (tag v0.2.0, asset `Zoomies-0.2.0-win.zip`, 146 MB, verified ZIP_OK, asar contains
  version 0.2.0 + demo-mode code). Repo is PRIVATE (flip to public on Diego's word).
- Windows build runs in clearly labeled DEMO mode (sources "DEMO — generated, not your
  actual screen", UI banner + DEMO tag) because real capture is not implemented —
  windowsBackend.ts + renderer banner + test added; TRY-ON-WINDOWS.md updated.
- Portable zip only: the NSIS installer target fails on this machine (`spawn wine
  ENOENT` — wine not installed, and installing it is a system change not authorized).
  build config reverted to zip-only; a true .exe installer is deferred until a
  wine-equipped build machine exists.
- Export on the user's Windows machine needs FFmpeg on PATH (or ZOOMIES_FFMPEG) —
  stated in the release notes. Installer is unsigned (SmartScreen warning) — also noted.
- 77/77 tests pass (new: windows demo backend test), typecheck/build clean.

## Run 2 — 2026-12-23 (nightly) — milestone 5: review screen

- **Review screen** (new view per recording, opened with a Review button):
  live preview player, zoom list with delete (toggle) and resize (scale
  slider) per automatic zoom, global zoom-strength slider, background
  controls (color swatches + custom color, padding, corner radius,
  blur/solid backdrop), reset-all-edits, and export — nothing more, per
  the milestone.
- **One camera path for preview and export**: new pure
  `src/shared/planner/projectEdits.ts` — `autoZoomSegments` lists the
  automatic zooms with stable ids (`auto-0`…); `effectiveCameraPath`
  applies project.json edits (disabled zooms removed, per-zoom
  scale/center overrides, `zoomStrength` multiplying only non-overridden
  zooms, everything clamped on-screen, path still ends at full screen).
  Export now uses it, so what the preview shows is what exports.
  `buildCameraPath` was refactored to share `buildPathFromSegments`.
- **Preview player** (`src/renderer/player.ts`): hidden `<video>` element
  as frame source, each animation frame drawn through the SAME
  `renderFrame` at reduced resolution (new downscaled-input support in
  `renderFrame`; full-res export output unchanged), audio tracks
  scheduled on the WebAudio clock with the shared cut map
  (`segmentsToSchedule`), master clock with drift correction. New
  `zoomies-media://` privileged scheme in main serves recording files to
  the renderer (CORS-enabled, confined to the recordings root) so media
  plays and canvas readback stays untainted. New IPC `recording:load` /
  `project:save`; all renderer-supplied paths are now validated against
  the recordings root. `project.json` is sanitized on read and on save
  (`src/shared/recording/project.ts`); it gains optional `zoomStrength`.
- **Shared pure audio helpers** (`src/shared/audio/silence.ts`, now
  node-free so the renderer can import it; ffmpeg decode moved to
  `audio/decode.ts`): `floatToInt16`, `quantizeCutsToFrameGrid`,
  `buildTimelineMap` (detect+quantize+map in one call, used by export
  and preview), `segmentsToSchedule`.
- Checked: 105/105 tests pass (new: projectEdits rules incl. override
  wins over strength, strength never zooms past full screen, center
  override stays on-screen, sanitize clamps, float/quantize/timeline/
  scheduling helpers, downscaled-input frame mapping, plus a real-ffmpeg
  integration test proving project.json background + deleted zooms reach
  the exported MP4), typecheck and build clean. Visual check on a copy of
  recordings/sample-02 with edits (zoom 0 deleted, zoom 1 at 3.5x,
  strength 1.2, solid #1a1023 background, padding 64): exported frames
  inspected — deleted zoom full screen, 3.5x zoom visibly stronger,
  strength-scaled zoom at 3.0x, background/padding/radius correct.
- Known problems: the Electron app was NOT launched here (no display) —
  the preview player's runtime glue (media scheme, WebAudio scheduling,
  video-element sync) is covered only by the pure-function tests; try
  steps 4-5 in TRY-ON-WINDOWS.md. Preview renders below full resolution
  and may drop frames on long recordings (milestone 10). Preview cut
  detection decodes via WebAudio, so cut points can differ from export by
  a few ms (both snap to the 30 fps grid). The cut-silences toggle is not
  in the review UI (out of milestone scope). Preload still reports version
  0.1.0 (pre-existing staleness).

## Run 3 — 2026-12-23 (nightly) — milestone 7: captions

- **Caption data + pure logic** ([src/shared/captions/captions.ts](src/shared/captions/captions.ts)),
  node-free so the renderer imports it: `groupWordsIntoSegments` (splits on
  pauses > 0.7 s and before word/char/duration budgets; lead 0.08 s, tail
  0.35 s, min duration 0.9 s; stable ids `cap-0`…), fixed-width word wrap
  (22 chars/line, max 2 lines — identical at preview and export resolutions),
  `captionStateAt` (binary search on the ORIGINAL timeline + karaoke active
  word: last started word stays lit through gaps), `captionsToSrt` (maps times
  through the silence-cut timeline; skips segments a cut removed), and
  `applyTranscription`. Captions live in project.json (`captions.enabled` +
  `segments[{id,startSec,endSec,text,words}]`); `words: null` after a hand
  edit (no fabricated timings) — sanitized on read/save in
  [project.ts](src/shared/recording/project.ts).
- **Burned-in rendering** ([font.ts](src/shared/captions/font.ts) +
  [frameRenderer.ts](src/shared/render/frameRenderer.ts)): a shared 5x7 bitmap
  font (uppercase style; lowercase renders as uppercase, original casing kept
  in project.json/SRT) drawn by the same renderFrame preview and export use —
  translucent rounded pill at the bottom of the content area, white text, the
  spoken word in the amber accent. New RenderStyle caption fields
  (font size, colors, pill alpha, bottom margin).
- **Transcription behind an interface** ([transcriber.ts](src/shared/captions/transcriber.ts)),
  same pattern as capture: speech-script fake for generated recordings
  (generator now writes a deterministic `speech.json`, manifest
  `files.speechScript`), a whisper.cpp backend (spawns `whisper-cli -oj -wt`,
  defensive JSON parser handling token-level and segment-level output), and a
  loud not-configured stub. **No model was downloaded** (job rules: only when
  the user asks); the whisper JSON parsing is unit-tested against representative
  samples but NOT verified against a real binary. Main picks per recording:
  speech script > `ZOOMIES_WHISPER_CLI`/`ZOOMIES_WHISPER_MODEL` env > stub.
  New IPC `captions:transcribe`.
- **Export + preview wired**: export burns captions per frame (original
  timeline, so cuts never desync them) and writes `export.srt` next to the MP4
  timed on the cut timeline (`ExportResult.srtPath`); the preview player draws
  the same overlay via `captionStateAt`. Review screen gains a Captions
  section: Transcribe button, enable toggle, per-segment editable text
  (targeted DOM updates — the player stays mounted).
- Checked: 149/149 tests pass (44 new: grouping/wrap/karaoke/SRT rules,
  sanitize rules, font rendering incl. highlight-only-active-word and
  resolution scaling, fake transcriber, whisper JSON parser, generator speech
  script, plus 2 real-ffmpeg integration tests — captions burned into the MP4
  verified on a solid-gray video through h264 noise, and SRT times verified
  against the silence-cut timeline), typecheck and build clean. Visual check on
  `recordings/sample-05` (1280x720, 10 s, seed 11, script `scripts/caption-demo.ts`):
  exported frames inspected — pill + readable text at 3 caption segments,
  karaoke highlight on the active word ("TO", "FOR"), no caption outside
  segments; SRT correct.
- Known problems / limits: captions render uppercase-only (bitmap font; a real
  font rasterizer is future polish); hand-edited segments lose word
  highlighting by design; whisper.cpp backend unverified against a real binary
  (needs the model, which is downloaded only on the user's word); long edited
  texts can overflow the 2-line wrap (kept, not truncated); the caption pill is
  not yet styleable from the review UI; "Reset all edits" does not clear
  captions (they are content, not style — the enable toggle is the undo).

## Run 3 (continued) — milestone 8: webcam bubble

- **Bubble planner** ([src/shared/planner/webcamBubble.ts](src/shared/planner/webcamBubble.ts)):
  pure `planWebcamBubble(cameraPath, actions, opts)` -> BubblePath, sampled by
  `bubbleAt`. Rects are stored in CONTENT-FRACTION coordinates so preview,
  landscape and vertical exports match at any resolution. While the camera is
  zoomed (zoom > 1.15) the bubble shrinks to 0.62x and moves to the corner
  FARTHEST from where the action appears in the output (action point mapped
  through the visible rect — the camera center alone would always map to the
  output center); idle returns to the bottom-right home corner at full size.
  Consecutive zoomed samples share one corner choice (mean focus) and x/y/w/h
  are EMA-smoothed (0.35 s) so moves glide; rects clamped inside the content.
  `projectEdits` now also exports `effectiveZoomSegments` (shared with
  `effectiveCameraPath`) so the bubble reacts to the zooms the viewer sees.
- **Rendering**: `drawWebcamBubble` in
  [frameRenderer.ts](src/shared/render/frameRenderer.ts) — webcam frame
  bilinearly scaled into the bubble rect, rounded corners, 2px light border
  (hard ring; roundedRectAlpha's outside-bbox bleed is gated on the inner
  bbox). New RenderStyle webcam fields. renderFrame takes an optional
  WebcamOverlay after the caption param; bubble draws under captions.
- **Export** decodes the webcam track (own fps) and draws the bubble per
  frame; `ExportOptions.webcamBubble` / project.json `webcamBubble.enabled`
  (default true) toggle it. **Preview player**: second hidden video element,
  clock-synced with the main video, bubble replanned on project edits;
  `RecordingMedia` gains `webcam`.
- Checked: 167/167 tests pass (18 new: planner rules incl. farthest-corner,
  shrink, smoothness bound, on-screen clamp, vertical, determinism; renderer
  bubble pixels/corners/border/scaling; sanitize; plus a real-ffmpeg
  integration test — red-webcam bubble measured present at idle, smaller
  during zoom, absent when toggled off), typecheck and build clean. Visual
  check on `recordings/sample-06` (script `scripts/webcam-demo.ts`): frames
  inspected — full-size bubble bottom-right at idle; shrunk and moved to
  bottom-left for a center-right action and top-right for a bottom-left
  action; rounded corners + border correct.
- Known problems: no review-UI toggle for the bubble yet (project.json only);
  the webcam decode adds a second raw-RGBA temp file (~0.5 GB/min at
  320x240p30) — same deferred streaming fix as the main video (milestone 10);
  during a corner transition (~0.35 s) the gliding bubble can briefly cross
  the output center.

## Run 3 (continued) — milestone 10 increment: streaming decode + render-loop speed

- **Streaming decode** ([src/shared/render/frameSource.ts](src/shared/render/frameSource.ts)):
  export no longer writes raw-RGBA temp files. ffmpeg decodes to a stdout
  pipe; a `ChunkQueue` (exact-size reads/skips over the async iterator) feeds
  a `PipedFrameSource` that reads frames sequentially with skip-forward —
  valid because the export clock (timeline.toOld) is monotonic — and reuses
  the last frame when outFps > inFps or at end of stream. Disk use for a
  10-min 1080p60 export goes from ~900 GB (impossible on this machine) to
  zero; memory is one frame buffer per stream. Decoder exit errors still
  surface; a finally-block safety net kills decoders on any throw.
- **Render-loop optimization** ([frameRenderer.ts](src/shared/render/frameRenderer.ts)):
  bilinear weights for the content mapping and the blur backdrop are hoisted
  into per-column/per-row tables (same math, same operation order as
  sampleBilinear — output verified bit-identical by the existing pixel-exact
  tests); the per-pixel loop no longer floors/clamps or allocates an array
  per pixel (sampleBilinear destructuring allocated ~2M arrays/frame at 1080p).
- **Measured** (scripts/bench-export.ts, this machine, 5 s clips @30fps
  outScale 1; 720p numbers are noisy ±30% on this box):
  - baseline (temp files, old loop): 720p 1.64 fps, 1080p 0.90 fps
  - + streaming decode: 720p 2.40 fps (+46%, decode now overlaps render), 1080p 0.87 fps
  - + hoisted tables: 1080p 1.24 fps (+38% vs baseline); 720p ~1.8-2.4 fps (noise)
  - memory: 20 s 720p export (600 frames) RSS 173-234 MB — same range as 5 s
    clips, i.e. flat with recording length (spread is JIT/GC warmup)
- **Not met / honest status**: a true 10-minute 1080p60 export would take
  ~8 h at 1.24 fps on this machine — the milestone's speed target is NOT
  reached. Getting there needs a different rendering strategy (GPU/WebCodecs
  or ffmpeg-filter-based rendering instead of the per-pixel JS loop) — an
  architectural decision left for Diego, not guessed at here. What IS done:
  disk-safe + flat-memory export of any length, and ~1.4-1.5x faster.
- Checked: 172/172 tests pass (5 new ChunkQueue tests; all pixel-exact
  renderer and integration tests still green after both changes), typecheck
  and build clean.

## Run 3 (continued) — milestone 11, batch 1 of 20 (judge automatic results)

- Added `scripts/judge-batch.ts`: generates varied recordings (seed, duration
  3-8 s, screen 1024x640..1366x768), exports each at 0.5 scale / 10 fps and
  extracts frames at every automatic zoom midpoint plus idle/end moments.
- **Batch 1 judged (4 recordings, 13 frames inspected)**: j01 (4 s, 1 zoom —
  short recordings compress clicks into one zoom as designed), j02 (6 s,
  1366x768, 2 zooms), j03 (8 s, 3 zooms), j04 (5 s, 1024x640, 2 zooms). All
  frames technically correct: zoom centered on the action with the enlarged
  cursor and click glow, idle frames full screen, rounded corners + blurred
  backdrop intact, no jitter or off-screen content visible. No visual defect
  worth fixing in this batch.
- **Worst finding of the batch was a real bug, now fixed** (commit c1d39a7):
  exporting with outFps < inFps hung forever (decoder blocked on a full pipe,
  close() deadlocked; 48-byte MP4). All earlier tests/benches used
  outFps >= inFps so it was never exercised. Fixed in frameSource.close()
  (destroy stream, kill, 5 s timeout race) + regression test.
- Remaining for future runs: batches 2-5 (16 more recordings). Limitation
  noted: the generator produces one scene structure per seed (positions
  jitter only), so "varied" currently means seed/duration/screen — richer
  scripted scenarios (typing-heavy, scroll-heavy, window-switching) would
  make judging more meaningful.

## Rebuild — 2026-12-23 (Diego: "fix it and make it better")

An audit of runs 1-3 found that the app could not record anything (Windows
builds only played generated demo clips) and that several features had never
worked outside the tests. What changed:

**Recording is real.** FFmpeg captures a screen or window without the pointer
(Electron ignores `cursor: 'never'`); a hidden "engine" window records
microphone, computer sound and webcam; `uiohook-napi` records mouse activity and
*that* something was typed, never what. Every track carries wall-clock times and
is lined up when the recording ends. After a crash the recording is rebuilt from
what was written. A start that fails leaves nothing behind.

**Export runs in Chromium** (WebCodecs through mediabunny), on the graphics card
where there is one, instead of a per-pixel loop in JavaScript. FFmpeg adds the
sound. Preview, export and tests share one plan and one drawing function
(`scenePlan.ts`, `scene.ts`).

**The picture.** Camera follows with a spring instead of stopping at each mouse
event; pointer smoothing without lag; smooth edges, a shadow on all sides, no
stretched content; captions in a real font (Inter) instead of 5x7 capital
letters; gradient background as default; bigger captions and pointer in vertical
videos.

**Mistakes fixed on the way**
- Silence cutting joined pauses across up to 0.3 s of sound, so words could be
  cut as "silence"; it gave up completely when pauses made up half of a
  recording; it cut silent demonstrations (clicks and typing now protect them).
- Captions could never have worked: wrong whisper.cpp options, words without
  length dropped, English only. The program is now included, the model (190 MB)
  is downloaded on request.
- Subtitle cues overlapped; captions ran across sentence ends.
- The crash "recovery" just marked empty folders as complete.
- FFmpeg had to be installed by the user; it is now in the package.
- Long recordings would have exceeded the Windows limit for command lines.

**Checked**
- 218/218 tests, typecheck, build.
- In the real app on this Linux machine, with a fake microphone and webcam:
  record, stop by shortcut, review, vertical, captions (stand-in program),
  export, cancel, kill and recover. Pictures follow clicks by 50-300 ms,
  which includes the time the clicked page needed to react on this busy machine.
- Export speed here, without a graphics card and with other work running: about
  5 frames/s for 720p with webcam, 3 for 1080x1920 (before: about 1 at 1080p).
  Real computers should be much faster; not measured.

- `dist/Zoomies-0.3.0-win.zip` built; its Windows modules are found inside the
  package (checked without running them).

**Not checked:** anything on Windows, and captions with real speech. No speech
model was downloaded, as PLAN.md leaves that to the user. See TRY-ON-WINDOWS.md.

**Tests that changed, not only grew**
- Removed with the functions they tested: `roundedRectAlpha` (1), zoom spring
  (2), demo backend (1). New tests check the visible result instead.
- "Merges pauses" now uses a 0.06 s click; it used a 0.2 s sound, which is as
  long as "yes". Two new tests make sure words are kept.
- "Crashed recording can be marked complete" became "does not pass off a crash
  that captured nothing as a recording".
- Pixel expectations for padding and cropping follow the new anti-aliasing;
  `projectEdits` tests read the planned zoom instead of a fixed 2.5; default
  background and corner radius expectations follow the new defaults.

## Redesign and move to Windows — 2026-12-23 (Diego: "professional level and insane ui", "move to my laptop")

Version 0.4.0. The redesign was started on the Linux machine and finished on
Diego's laptop (Windows 11, i7-1355U, Intel Iris Xe, 16 GB, 125 % scaling).

**New**
- The whole interface, in Preact: start screen with a live picture of what will
  be recorded, library, editor, settings, export window, app icon.
- The editor's timeline shows the original recording with its sound. Zooms can be
  moved, resized, added and deleted; parts can be cut and brought back; the ends
  can be trimmed. Everything can be undone. The raw recording is not touched.
- Panels for look (wallpapers, own picture), zoom, pointer, camera, captions, sound.
- While recording: a small recorder bar (time, level, pause, start over, delete,
  stop) and a countdown that Escape stops. Both are kept out of the recording.
- Export: 720p to 4K at 30 or 60 fps, live picture, drag the file out.

**Windows development works.** `npm install` and `npm test` use FFmpeg from
`.tools/win`, never one that happens to be installed.

**Mistakes fixed on the way**
- "Bring back" on a pause joined with a hand-made cut restored only one of them;
  cutting next to a restored pause cut the whole pause again.
- Closing the app while the hidden video window was starting caused an error.
- The camera's shadow ignored the shadow setting; the last word of a sentence
  could stand alone as a caption; the recorder bar could miss its first message.

**Checked on Windows, with made-up recordings and a fake microphone and camera**
- 254/254 tests, typecheck, build.
- The app driven by scripted clicks: start screen, settings, editing, all panels,
  vertical, scripted captions, export, cancel. Playback at 60 fps; a 14 s video
  took 11-18 s to export at 1080p60, wide or vertical.
- `dist/win-unpacked/Zoomies.exe`: starts, loads the window and mouse modules and
  exports with the FFmpeg inside the package.

**Not checked:** any real recording on Windows (screen, microphone, camera,
pointer left out, global mouse, crash recovery) because it would show Diego's own
screen and needs their yes; captions with real speech; own pictures as background;
dragging the file out. See TRY-ON-WINDOWS.md.

**Known limits:** a vertical video that follows the pointer can cut off text at
the sides of wide forms. The app is not signed.

**Seen once, not explained:** in one of two starts of the package, Windows refused
Chromium the picture of a screen for the start page ("Duplication failed" in the
log). The app went on working. Recording uses FFmpeg, not this.

**Tests that changed, not only grew**
- The stand-in for the speech program is started through Node, because Windows
  cannot run a `#!` script. Same assertions.
- The webcam export test uses a plain gray background: the new default wallpaper
  contains the red it looks for. Same assertions.
- The default backdrop is expected to be the wallpaper instead of the gradient.
- "Brings back a silence or a manual cut" passes a range instead of a moment.

## Speed — 2026-12-23 (Diego: "I want 10x performance improvements") — version 0.5.0

**10x was not reached.** Measured on Diego's laptop (i7-1355U, Intel Iris Xe) in
the real app, made-up 5-minute recordings, 1080p at 60 fps, 2:23 after silence cuts:

| | 0.4.0 | 0.5.0 | |
|---|---|---|---|
| Export, no camera | 143 s | 35.5 s | 4.0x |
| Export, with camera | 149 s | 95.5 s | 1.6x |
| Opening a recording again | 600-650 ms | 11-16 ms | about 50x |
| Pictures recorded in 30 s, mostly still screen | 1,798 | 303 | 6x fewer |

Each version used a recording made by its own recorder. Other programs were running.
With a camera, the renderer alone on one same recording (57 s) was only 1.2x faster.

**What changed**
- The video is made in parts by three encoders side by side (two above 1440p).
- A picture that looks like the one before is not drawn or encoded again.
  **So exported videos have a variable frame rate**; a picture is repeated at
  least every half second.
- Encoders start while the export window is open. Sound is made during the
  picture, not after it. Silences are looked for only once per recording.
- Drawing: background and shadow are painted once and laid over the video.
- The recorder leaves out pictures of an unchanged screen, at least four per
  second stay. A complete picture is recorded every two seconds.

**Why not 10x.** The graphics chip encodes about 205-255 pictures per second
(Chromium cannot switch on its faster mode), and Chromium does all drawing in one
thread. A camera changes 30 times per second, so little can be left out there.

**Tried and not used**
- A second hidden Zoomies process for half of the video: no gain in the real app.
- Keeping pictures on the chip (`enable-skia-graphite` with
  `MediaFoundationD3DVideoProcessing`): half the processor load, 12 % less time.
  Experimental in Chromium and it would also draw the whole interface. Worth
  another look with a newer Electron.
- Scarlet (Forward-Future, MIT): its fast encoder needs an NVIDIA card. On Intel it
  uses FFmpeg's, which here was no faster once it is fed finished pictures.

**Checked:** 267/267 tests, typecheck, build; the app driven by scripted clicks
(start, editing, export, cancel, vertical); the old and the new
export have the same length and sound, and made from the same recording their
pictures match (3,414 compared, camera and cuts included, the worst 52.5 dB). Export without the graphics chip works.

**Not checked:** the new recording command on a real screen (only with a made-up
one), and other graphics cards than Intel. No existing test was changed.

## Smoother motion — 2026-12-23 (Diego: "the zoom-in and all that is clunky") — version 0.5.1

**What was wrong**
- The camera was planned on the uncut recording, so it jumped wherever a pause was
  cut out: in one recording from 2x to almost 1x within one frame.
- Zooms reached full speed after 0.08 s. They now start gently, land softly and take
  1 s instead of 0.6 s.
- Between two near actions it went out and in again. It now goes straight across
  (at most 1.5 s between the zooms), rising a little on a long way.
- It chased the pointer with a spring. The way is now averaged over past and
  future, so it neither trails behind nor starts abruptly. Same for vertical videos.
- The camera bubble stopped at each of its 30 positions per second.
- The preview was timed by the sound card, whose clock moves in steps of 8-21 ms.

**Measured** on the mouse data and cuts of three real recordings (the videos were not
looked at): largest change of zoom speed between two frames 39 -> 0.11 (logarithm
per second), jerky frames 28 -> 0.

**Checked:** 278/278 tests, typecheck, package; the packaged app plays a made-up
recording at 60 fps and exports it no slower than 0.5.0.
**Not checked:** how it feels to Diego; dragging zooms in the editor by hand.

**Test that changed, not only grew:** "eases like a spring that does not bounce"
demanded the old quick start (over 85 % done halfway). It now demands soft ends.

**Good to know:** zooms start 0.35 s earlier than before. Which clicks share a zoom has
not changed, so edits saved in a recording still belong to the same zooms.

## Picture and pointer together again — 2026-12-23 (Diego: "it seems bad") — version 0.5.2

**A mistake of 0.5.0.** In Diego's first recording with 0.5.1 the picture ran about 0.7 s
behind the pointer, zooms and voice. The three made before 0.5.0 are fine (about 0.05 s).
Since 0.5.0 unchanged pictures are left out, and the Intel encoder then writes wrong
times. The test used only the software encoder, so it did not notice.
**Recordings made with 0.5.0 or 0.5.1 stay out of step;** the right times are not in the file.

**Also found and repaired, older than 0.5.0**
- Still screen at the start: Zoomies believed the recording began up to 1.9 s later than it did.
- Still screen at the end: FFmpeg did not hear "stop", was ended by force after 8 s, and
  the last changes were lost. Every picture is now on disk at once (NUT file instead of
  Matroska) and stopping takes about 1 s.
- Movement: on a screen faster than 60 Hz (one of Diego's runs at 75 Hz) 20-30 % of the
  pictures were skipped. Now up to 120 per second are taken, up to 2560x1600; larger
  screens keep the limit of 60.
- A recording now lasts until it was stopped, also when nothing moved at the end.

**Measured** by recording a small window of our own with nine changes at known moments,
still for 0.3, 1 and 2.5 s first: all nine there, 0-18 ms off, one 48 ms. Before: 4 of 9, up to 1.9 s off.

**Checked:** 287/287 tests, typecheck, package; the packaged app plays and exports a recording
that ends with a still screen. The recording test now runs through every encoder the
computer has, and fails when the repair is taken out.
**Not checked:** a whole screen with microphone and camera (that would film Diego's screen);
NVIDIA and AMD encoders, whose settings changed too. The limit of 120 was measured only for
movement: the laptop got locked, and behind the lock screen Windows draws late, with the
old limit as well. Encoding without delay is slower on Intel: 134 instead of 194 pictures
per second at 1080p.

## Live view and zooming by hand — 2026-12-23 (Diego: "see what I am filming", "not all automatic") — version 0.6.0

- **Live view:** with two screens, the one that is not filmed shows what is, during the
  countdown and the recording. "With zooms" moves like the video, "Whole screen" draws a
  frame around what the camera shows. It can be moved, resized, closed, or switched off on
  the start screen. It never appears in the recording. If it fails, the recording goes on.
- **Zooming by hand while recording:** click a place in the live view (the camera stays
  there), or press Ctrl+Alt+Z or the magnifier in the recorder bar (it follows the
  pointer). The same again zooms out. These become ordinary zooms in the editor.
- **Automatic zooms can be switched off** on the start screen, in the live view and in the
  editor. The switch counts for the whole recording and can be turned back any time.
- Where a zoom by hand and an automatic one meet, the one by hand wins.

**Good to know:** the live view cannot know what comes next, so its zooms start about a
second later than in the finished video and move more simply (`liveCamera.ts`, while the
video uses `zoomPlanner.ts`). Background, margin and vertical shape are not shown there.

**Checked:** 299/299 tests, typecheck, package; the whole app on Diego's two screens, filming
only a small test window: clicking to zoom, moving on, the recorder bar, the switch, the
result in the editor. The live view costs the recording nothing (59.8 pictures per second
with it, 59.3 without).
**Not checked:** pressing Ctrl+Alt+Z on a real keyboard, and automatic zooms in the live view
with a real mouse (only their logic is tested).

## A calm camera — 2026-12-23 (Diego: "it's zooming in and zooming out, so broken") — version 0.6.1

**What was wrong:** the camera left 1.2 s after every click. Someone who clicks every few
seconds got in, out, in, out; the live view of 0.6.0 showed it at its worst, because it
cannot know that another click is coming. Also, zooms next to each other were differently
strong, and on long ways the camera widened and closed again.

**Now**
- With at most 4 s between two automatic zooms the camera stays in and moves across. This
  is also decided on the finished video, where cut pauses bring zooms together.
- Automatic zooms that belong together are equally strong (the widest one counts).
- With nothing to do it leaves 2.5 s after the last click, later while typing or scrolling.
- The live view stays in for 5 s after the last click.
- Zooms changed or made by hand keep their own strength and end where they were put.

**Measured** on Diego's six recordings (mouse data and cuts only): changes between in and
out 2, 6, 6, 4, 6, 8 -> 2, 2, 2, 2, 2, 4. Two is the least a video with a zoom can have.
The recordings already made get this too, as nothing is stored about automatic zooms.

**Tests whose old expectation changed on purpose:** four in `zoomPlanner.test.ts` (when it is out
again; which gap counts as "far apart") and two for the live view. New: 20 random click
sequences must give exactly one way in and one way out.
**Checked:** 304/304 tests, typecheck, package (it starts). **Not checked:** how it feels to Diego,
and the calmer live view with a real mouse.

## Polished zooms — 2026-12-23 (Diego: "make the zoom and all that as polished or more") — version 0.7.0

- **Motion blur** while the camera or the pointer moves: every part of the picture is blurred
  along its own way, as with a real shutter (1/60 s at 100 %, slider 0-200 %, on by default). The
  same for every frame rate, so the preview looks like the export.
- **Sharper text when zoomed in:** a filter of our own on the graphics card (`optics.ts`)
  instead of plain stretching. No AI model, nothing to download.
- **Speed:** Calm, Normal, Quick or Instant (cuts without moving); Instant also for one zoom.
- **Timing:** how early automatic zooms are there, and how long they stay (0.5-6 s).
- **Magnifying glass:** a zoom can be a round glass over the spot instead (`magnifier.ts`).
  It can follow the pointer; the camera picture gets out of its way.
- **Use for new recordings** keeps speed, blur and timing for everything recorded later.

**Good to know**
- Speed and timing never change which clicks share a zoom: edits are stored as "first zoom,
  second zoom", and would otherwise land on another one.
- A cut of the camera is two keyframes at one moment (`CameraPath.cuts`); nothing is averaged
  or blurred across it.
- Without a graphics card (`SceneKit.optics` is null; the tests, exports after a broken encoder)
  an ordinary canvas draws the same blur in fewer steps, and text is as soft as before.
- The live view while recording does not know any of this; it keeps its own simple movement.

**Measured** on this laptop
- Text enlarged 2x, compared with text really drawn at that size: steepness of the edges
  81 % instead of 54 %.
- Where the drawing changes from the canvas to the graphics card, at most 1 of 255 levels differs.
- Export of 20 s in 1080p60 (made-up recording, 4 zooms): 112 and 98 pictures per second,
  before 116 and 111. The preview stays at 60 per second.

**Checked:** 323/323 tests, typecheck; the packaged app opened a made-up recording, every new
control was used in the editor, and its export showed the glass, the blur and crisp text.
**Not checked:** how it feels on Diego's own recordings, other graphics cards, and a whole new
recording with "Use for new recordings" (its parts are tested one by one).

## You direct the zoom — 2026-12-24 (Diego: "too fast… moves around… zooms at the wrong spot… doesn't follow", "control the zoom live") — version 0.8.0

**A calmer automatic camera** (`zoomPlanner.ts`; also for recordings already made)
- It stands still while the pointer works in the middle 60 % of the picture. When the pointer
  leaves that part and stays away, the camera goes there once and stands still again. Before, it
  trailed after every movement.
- It sets off 0.6 s before a click that would be outside, so it is there in time.
- Automatic zooms that follow each other are one long zoom that follows, not a trip per click.
- Moving on to the next place takes longer. The first zoom in is as fast as before.

**Directing while recording**
- Holding Ctrl and the left Alt puts a see-through window over the filmed area (`Aim` in
  `overlays.ts`, page `src/aim`): wheel, drag an area, click. The right Alt is AltGr and does nothing.
  Only the state of these two keys and of the mouse buttons is asked for, only while recording.
- New keys: Ctrl+Alt+Up/Down, Ctrl+Alt+X. New in the live view: wheel, dragging, levels, follow, speed.
- Every zoom keeps its own strength (`MarkedZoom.scale`). Changes within 0.7 s are one movement.
- **From the first zoom by hand the automatic ones stop** (`autoUntilMs`). Planned ones after that are
  switched off in the project, not lost.
- The live camera follows by the same rule as the finished video, and hurries only when the pointer
  is about to leave the picture.

**Measured** on Diego's eight recordings (mouse data only)
- Fastest movement while zoomed: up to 1.6 views per second -> at most 0.9, mostly under 0.5.
- Pointer outside the picture: 0-1 % of the zoomed time in five recordings, 5 % in two, 16 % in one with
  only 1.3 s of zoom. Live camera (it can only react): 1-8 %, before up to 10 %; the same short one 43 %, before 51 %.

**Tests whose old expectation changed on purpose:** two in `zoomPlanner.test.ts` (a movement inside the
picture no longer moves the camera; a click has to be in the free middle in time, not exactly
centred) and one in `liveCamera.test.ts` (where it stops after following). New tests cover the opposite:
it does stand still, goes once, does not pass the pointer.
**Checked:** 338/338 tests, typecheck; the packaged app, filming only a small test window: wheel, drag,
levels, speed, drawn frame in the live view; holding the real keys Ctrl+Alt (pressed by a script)
opened the aiming window over the filmed one, it is left out of recordings, took the mouse, did not
take the keyboard away and went when they were released; area and wheel in it (made-up mouse); every
zoom arrived in the project. All four shortcuts were free.
**Not checked:** a person's hand on mouse and wheel, aiming over a whole screen or on the second one, how the
calmer camera feels to Diego. Programs that use Ctrl+Alt themselves (Blender, Photoshop) do not get
mouse actions with it while a recording runs.
**Not now:** live streaming. OBS cannot see the live view, because Zoomies hides its windows from
every recording; it would need a clean output window made for that.

## Live pictures that are live — 2026-12-24 (Diego: "the preview is the laggiest I have ever seen") — version 0.8.1

**Measured first:** the start screen's picture was a new photo every 1.5 s; the live view got 24
pictures per second during a recording, unevenly, because Electron copies each one through the
processor. The editor was fine (60 redraws per second, at most 0.02 s for a jump at a cut).

**Now** both get pictures from the graphics chip (`livePictures.ts`: a second FFmpeg with `gfxcapture`,
shrunk to about 1280 x 720, uncompressed, only shown and never written).
- Its limit has to be 120, as for the recording: with 60, Windows drops a third of the pictures.
- One picture may wait for its turn (`LivePictureView`), or two arrive for one refresh and none for the next.
- Equal pictures are left out, or the start screen on the filmed screen would cause its own next picture.
- Where this way does not exist (Linux, old Windows), the old ways are still there.

**Found on the way:** Windows functions asked for by two parts at once failed ("Duplicate type name"),
now loaded once; preload scripts must not share a file (`isolatedEntries`), the sandbox cannot load it.

**Checked:** 341/341 tests, typecheck; the packaged app on this laptop, filming a moving test pattern of
our own over the whole main screen: start screen 58 pictures per second, live view 56 (52 while zooming),
the recording a steady 60 with the live view open. (With the measuring code running it was 46; reading
pixels back is what costs.) From the screen to the live view it takes about 0.18 s, measured the same way.
**Not checked:** windows as a source, the second screen as the filmed one, running on battery, other graphics chips.

## Zoomies — 2026-12-24 (Diego: "rename and make it a proper app that's downloadable and shareable") — version 0.9.0

- New branch `zoomies` from `redesign-0.4`. **The app is called Zoomies** in every window,
  text, file name and setting. New videos go to `Videos\Zoomies`, unless another folder was chosen.
- **Logo:** a Z drawn in one go, ending in the record dot. Of four drafts the one that is
  still readable at 16 pixels. `npm run icon` makes a real ICO with nine sizes.
- **Installer** `Zoomies-Setup-0.9.0.exe`, 156 MB (the zip is 197 MB): for this user only, no
  questions. Not signed, so Windows warns about an unknown publisher.
- **Checked for real on Diego's PC** with `npm run check:install`: installs in 16 s, records a
  test window, exports it, installs over an open copy, uninstalls, recordings untouched.
  All 343 tests pass.
- Not in this version yet: the window for OBS and the low memory use of `main`.
- Nothing was published or pushed.

## The window for OBS — 2026-12-24 (Diego: "lets test the obs thing") — version 0.10.0

- **Go live** on the start screen opens "Zoomies Live", a window with nothing but the
  finished picture. Not a copy of `main`'s: it draws with `drawScene` and moves with
  `LiveCamera`, like recordings here, so stream and video look alike. The camera hears
  everything 0.7 s early (`stream/director.ts`, 8 tests). The zoom keys work, too.
- From `main`: capturing through FLV, the 1 s delay held as compressed video, and
  the window's place behind all others.
- **Fixed on the way:** a click on another program is heard before that program comes to
  the front. Going by keyboard focus, the first click after leaving Zoomies was lost.
  The stream goes by the window under the pointer instead. Recordings still go by focus,
  where it matters less because Zoomies is minimized.
- Uninstalling now also removes the installer's own copy of itself (150 MB).
- Measured with `npm run check:stream` on a test window: 60 pictures per second, 1 s late
  within 31-55 ms, zoomed 76% of the way when the click is seen.
- The packaged app passes the same checks: 56 pictures per second, late by 1 s within
  25-73 ms, 81% zoomed at the click. While live with a mostly still test window: 0-7% of the
  processor and about 600 MB of memory (start screen alone 412 MB; see roadmap 1.3).
- 355/355 tests pass.
- Not tested: OBS itself with this version, a broadcast, a second screen, showing the
  entire screen, and the new uninstall step (Diego has Zoomies installed, so
  `check:install` was not run; it checks that step next time).

## Ctrl+Alt while live — 2026-12-24 (Diego: "I also want ctrl alt control") — version 0.10.1

- Holding Ctrl and the left Alt over what is shown opens the same see-through window as while
  recording: wheel, drag an area, click. Not in the picture for OBS.
- What a key or the mouse means is worked out in one place for recordings and the stream now
  (`planner/steering.ts`, taken out of `recording.ts`). The stream only gets the resulting zoom.
- **Different from recordings on purpose:** automatic zooms go on after a zoom by hand has ended.
  A live picture has no editor to add them later, and nobody looks for a switch while live.
- 357/357 tests pass. `npm run check:stream` on the packaged app: 59 pictures per second, wheel and
  click zoom, with the real keys but a made-up mouse, because a Windows dialog covered the screen.
- The delay check failed in four runs while other work kept the computer busy (up to 0.2 s off). Measured
  in turns with 0.10.0 right after: both pass, both about 0.07-0.09 s off. Not caused by this change.
- `check:stream` now refuses to run while another Zoomies is live. It had filmed Diego's own live
  window by mistake (deleted unseen).
- Not tested: a real mouse wheel, drag and click with the keys held while live, and OBS itself.

## Purple preview — 2026-12-24 (found by Diego) — version 0.10.2

- The live picture (start screen, live view) had wrong colours. `mpdecimate` does not know NV12, so
  FFmpeg quietly handed over yuv420p: as many bytes, right brightness, wrong colours. NV12 is
  asked for last now. Recordings, exports and the window for OBS do not use this step.
- `liveColors.test.ts` runs the app's own command on painted pictures: 4 of 5 fail with the old one.
- Measured in the app, whole screen: average colour [63, 61, 60] in the preview and straight from
  Windows; 0.10.1 had [71, 65, 72] for [64, 61, 60]. 362/362 tests pass.
- Not looked at: the live view on a second screen (same command). Found on the way: roadmap 1.2b.

## Half the memory, and awake while live — 2026-12-24 (Diego: "make it better and optimize for my pc and obs") — version 0.10.3

Made on branch `zoomies-light`, because another session was at work here, and put on top of 0.10.2 afterwards.

- **The start screen's live picture took up to 1 GB.** Every picture became a new `VideoFrame`, and
  the graphics driver kept hundreds of them. `pictureScreen.ts` sends all of them through the same
  two textures. Compared with the old way: 0.5 to 1 of 255 levels apart on average, 10 at most.
- **Fixed: the laptop could go to sleep during a recording or a stream.** `main` prevented that; this version did not.
- While recording or live, Zoomies' processes go ahead of ordinary programs (`effort.ts`) and get
  their old place back afterwards.
- The hidden window for recording and export is closed while live. No spare process, no separate
  one for the network, and Chromium may not stop drawing the window for OBS because it is covered.
- New: `npm run check:load`, about a minute, does not touch the mouse.

**Measured** on this laptop, on battery and busy with other work; window with moving text; average / peak

| | 0.10.0 with the unfinished 0.10.1 | now |
|---|---|---|
| Start screen | 948 / 1128 MB | 539 / 565 MB |
| Live for OBS | 926 / 1105 MB | 718 / 753 MB |

60 pictures per second in both. Opening the window for OBS 16 times each: 0.4-0.7 s, before 0.5-8.9 s.

**Checked:** 370/370 tests, typecheck; before 0.10.1 and 0.10.2 were in it, the window for OBS on a test window: 60 pictures
per second, 1 s late within 67-110 ms, closes with Zoomies. The packaged 0.10.3: start screen 536 / 577 MB, live 728 / 771 MB
at 59 pictures per second; eight pure colours in the preview at most 2 of 255 off.
**Not checked:** `check:stream` with 0.10.3, because it takes the mouse and Diego was at the PC (earlier its zoom part was skipped,
something covered the test window), OBS itself, a real recording with
this version, whether sleep is really prevented over a longer time, installing it.
**Not explained:** twice, before the last changes were all in, the window for OBS was not ready within
30 s while the PC was very busy. It did not happen in the 32 openings after that, old and new version together.

**OBS on this PC** (only read, not changed): both sounds have Sync Offset 0 and need 1000 ms; the encoder
for streaming is x264, QuickSync would take that off the processor.

## The preview shows a window at once — 2026-12-24 (Diego: "what now") — version 0.10.4

- **Cause of roadmap 1.2b:** FFmpeg's encoder for plain pictures works with several threads and keeps
  each picture back until the next one comes. A window that stands still has no next one, so nothing
  came for 3 s and single pictures took over. And everything else was one change behind: measured with
  a window that turns black and white every 3 s, the preview showed black when it was white.
  The live view on a second screen uses the same command. `-threads 1` fixes it (`livePictureArgs`).
- Earlier it worked "outside the app" because it was tried with a window that moved.
- **Not affected**, measured the same way: recordings and the window for OBS. Both get the first picture
  of a still window in 0.4-0.7 s.
- New test in `liveColors.test.ts`: the app's own command, with a second picture that comes a minute
  later. Without the fix 0 bytes after 10 s.
- **In the app**, chosen on the start screen, with other projects' tests running on this PC: moving
  window 31 and 44 pictures per second, first one after 0.2-1.3 s; a still window 1.8 s; no single pictures. 371/371 tests, typecheck.
- **Not explained for certain:** in the app the still window drew 24 pictures per second. The same
  command alone gives exactly 1. Somebody was using the mouse, and the preview shows the pointer.
- **Not checked:** the live view on a second screen, OBS itself.

## Face and screen — 2026-12-24 (Diego: "start on the face and screen views") — version 0.11.0

- **Three views:** the face alone, face and screen next to each other, the screen with the small camera. They
  move into each other in 0.9 s (following the camera speed; "Instant" cuts). In upright videos the face is above
  the screen. The screen is never stretched, and zooms go on working in the smaller place.
- **By itself** (`planner/viewPlanner.ts`): the face, and the screen from 0.6 s before something happens there
  until 5 s after. A pause under 7 s is not worth the face, so it stays calm. "Something" is a click, typing,
  scrolling, pointing (over 5 % of the width), a zoom made by hand, or **much of the picture changing without the mouse**,
  such as a video playing. That comes from the sizes of the encoded pictures (`recorder/busy.ts`), read while
  the video is copied anyway: a caret needs 2-10 kB/s at 1080p, scrolling 60-170. The three largest pictures of each
  second do not count, because the graphics chip corrects a detailed still picture in one large step.
- **By hand:** Ctrl+Alt+Left/Right or three buttons in the recorder bar while recording; a lane in the timeline, keys
  1/2/3 and the Camera panel afterwards. Choices are ordinary edits and survive a crash. Settings can switch
  the automatic changes off for new recordings. Old recordings look as before.
- **Camera at 1080p, 12 Mbit/s** (was 720p, 8), as the face can fill the video now.
- **Found on the way: the camera file ended early in 2 of 8 test recordings** (after 2 and 26 s) while another
  program kept the PC very busy, and nothing said so. It could not be made to happen again, so the cause is **not
  known**. What the code did wrong is: a recorder that dies, or one failed write, silently cost everything
  after it. Now it is watched and started again in a new file, and the pieces are joined at the right times. If the
  camera never comes back, the video stays on the screen instead of showing a frozen face.
- Checked: 406/406 tests (35 new), typecheck, build. In the real app with Chromium's made-up camera and a test
  window of ours: recorded 42 s, changed views in the bar, saw the automatic ones in the editor, undid an edit, exported
  1080p and looked at one frame per second. Made the camera recorder hang and end on purpose: 3.4 s and
  under 1 s were missing, the rest fits. Every way between the views was looked at in 16:9, 9:16, 1:1 and 4:5.
- Not checked: a real camera, a real five minutes, pressing the two new shortcuts on a keyboard (they registered
  without a complaint), pulling the ends of a view in the timeline with the mouse.

## Live with your face, recorded, and edited by an AI program — 2026-12-24 (Diego: "while filming (and live streaming) I can control and click and zoom ... after i can edit it or claude can do it too") — version 0.12.0

- **The camera is in the window for OBS** when it is switched on, with the three views of a recording, the same keys, and
  buttons on the page. It waits its second as compressed video like the screen (`stream/delayed.ts`, `stream/camera.ts`). While
  zoomed in the small camera goes to the corner farthest from the pointer (`shared/stream/face.ts`). By itself the live view
  never changes between face and screen: that needs to know the next seconds. A camera that cannot be opened is
  said on the page and the stream goes on; one that freezes disappears after 1.5 s.
- **Record while live.** It was refused before, so nothing was left of a stream. The window for OBS leads: keys, mouse and buttons
  steer it, and it passes every zoom and view on to the recording, where they are ordinary edits. If it is closed, the
  recording takes over the keys. Exports still have to wait until the stream is over.
- **Edit with AI:** writes `FOR-AI.md` (how to), `overview.json` (words, cuts, zooms, views as they are now, also those Zoomies
  made by itself) and a copy of the edits into the recording's folder, and copies the request. Changes to `project.json` by any
  program show up in the open editor as one step to undo; before, the editor overwrote them. What Zoomies does not understand
  is dropped and the clean version written back. A broken file changes nothing and cannot keep a recording from opening.
- Checked in the real app with a test window of ours and Chromium's made-up camera: live, face, Record, both, screen, zoom in and out
  from the bar, closed the window for OBS, went on recording, stopped. Zooms and views in the project match what was
  pressed; the live picture was looked at around every change; 60 pictures per second while recording. Then a script changed
  `project.json` the way the guide says: visible after 0.4 s, 30 s became 27 s, undone with one press.
- **Seen once, not explained:** the recorder bar came about 16 s after Record, while live, with a screen measurement running and
  the processor at 60 %. Timed again four times: 3.4 and 5.8 s live, 1.4 and 1.7 s otherwise, without a countdown.
- **Not checked:** OBS, a real camera and whether lips fit the voice live, a real Claude Code, `check:stream` (it takes the mouse and Diego
  was at the PC; its button for closing was renamed), memory while live with the camera and a recording.

## The clip that lagged — 2026-12-24 (Diego: "the lag is horrible, the zooming in is laggy") — version 0.12.1

His own 55 s clip was measured (on a copy), with the installed 0.12.0.
- **The recording was fine:** about 50 pictures per second wherever something moved, with the PC at 75-99 % of its processor and
  92 % of its memory (visible in the clip's taskbar), on battery.
- **Pauses were cut through what he was showing:** 21 cuts, 30.8 of 55.5 s. The pointer jumped by up to 635 pixels and one cut
  swallowed a whole zoom made by hand. An export would have shown the same. Now a recording notes when something was being shown
  (`shown` in `recording.json`: pointer on its way, zooming by hand, much of the screen changing), and nothing is cut there. The same clip:
  12 cuts, 10.6 s, no jump of the pointer. **Older recordings keep their cuts**, so finished videos do not change their length.
- **The preview stood still at cuts:** each one was a jump within the video, which took up to 3.9 s on a busy PC, while the zoom
  went on over a frozen picture. Now a second copy waits behind the next cut (`renderer/cutVideo.ts`), small delays are made up
  for by playing a little faster, and the graphics program is made ready before playing.
- **First in line:** also while the preview plays, and for the live view's pictures and windows opened during a recording.
- Measured with the clip, on only two of the small processor cores: the old one stood still in 4 of 6 runs (0.2, 0.3, 0.7 and
  7.3 s in all), the new one in none of 5. **Dropped pictures under that load are about the same** (old 11-57 per second,
  new 46-60). The packaged 0.12.1 without that limit: 60 per second, no gap over 17 ms, nothing stood still.
- 442/442 tests, typecheck.
- Filmed a test window in the real app with the live view and a zoom: saved with `shown`, all processes went first and gave it back.
- **Not checked:** a whole screen filmed while other work keeps the PC busy, how smooth the live view is then, Diego's eyes.

## Faster and lighter — 2026-12-25 (Diego: "my friend ... said there's 10x improvements to be made, efficiency, memory, speed, but also quality") — version 0.12.2

**10x in two places, not overall.** Old = 0.12.1 and new, run in turns on this laptop with other programs open:

| | 0.12.1 | 0.12.2 |
|---|---|---|
| Names of windows and screens | 340-750 ms | 2-15 ms |
| Start until Record can be pressed | 2.2-2.7 s | 1.6-1.7 s |
| Opening a 10-minute recording, first time | 1.0-1.3 s | 1.2-1.4 s |
| The same after a restart | 1.0-1.3 s | 0.44 s |
| Editor with 10 minutes of sound, highest / settled | 1147-1540 / 903-971 MB | 723-771 / 582-602 MB |
| Export with camera, 17.4 s of 1080p60 | 13.9-18.8 s, mean 15.9 | 12.1-12.9 s |
| Start screen (`check:load`) | 539 MB | 517 MB |
| Live for OBS (`check:load`) | 758 MB | 775 MB: not better |

- **Export and preview waited for the graphics chip after every picture** (`gl.getError()` in `optics.ts`: 55 % of the time of
  the export's thread, measured with the start screen's live picture running). Now once per picture size. The three lanes also threw each other's screen picture off the chip: room for four.
- **Lanes take neighbouring parts** (`shareOut`). Taking every third one meant decoding the camera twice.
- **The export's progress bar slowed the export:** its gliding redrew the whole window nearly all the time. It moves in steps now.
- **Sound in the editor is read in pieces** (from `main`, but clock and sound start together once the first piece is there). Before,
  all of it was in memory, and long recordings were played at a lower quality to make it fit: 31 kHz at 10 minutes, about
  10 kHz at 30. Now always as recorded. Pieces join without a gap (measured: 0 samples), also after a jump.
- **Pauses are looked for once per recording** and kept in `pauses.json` next to it. Same cuts as before. Count up `PAUSES_VERSION`
  in `exporter.ts` when silences are found in another way.
- **Names of windows come from Windows itself**; Electron, which looks at every window, is only asked for the pictures once the list is open.
- The hidden window for camera and export opens when the pointer goes for Record, and closes after 100 s without work.
- The camera writes a complete picture every 2 s (Chromium's own choice was 3.4-6.8), so cuts in new recordings have less to decode.
- The installed app no longer tries out its own FFmpeg at every start, which stopped everything for a third of a second.
- New: `npm run check:speed`, under a minute. Drives the real screens with a made-up recording.
- **`check:load` was broken since 0.12.0:** at its end it pressed Record instead of Close window. Repaired.

**Checked:** 457/457 tests, typecheck. In the real app: old and new export compared picture by picture (521, the worst 42 dB, half
above 62 dB, same length and size); cancelled and exported again; vertical, 720p, without camera, one second long. A test window
recorded with Chromium's made-up camera and microphone: starts no later than before. The new list has the same windows and names as Electron's.
**Not checked:** a real camera or microphone, OBS, other graphics cards, `check:stream` (it takes the mouse), listening to the preview with ears,
the effect on the preview's smoothness.
**The packaged 0.12.2** (`dist/win-unpacked`, another session testing on the same PC): ready to record in 1.1-2.3 s in seven of nine starts, export
11.1 s; right after building, with the virus scanner at work, 5.0 s and 25 s. One start took 14.3 s and did not happen again in six more; cause not found.
**Tried and not used:** the camera straight from the decoder instead of over a canvas: slower (14.5-14.8 s).
**What limits the export now:** one thread in Chromium's graphics process is 100 % busy while the chip itself is about half idle. Each picture
goes there in about three separate drawings. See roadmap 4.2.

## Tools for AI programs — 2026-12-25 (Diego: "my friend says the agentic features are not up to par ... if he's right tell me and fix it") — version 0.13.0

Made on branch `zoomies-agent`, on top of 0.12.1, because another session was working on 0.12.2 in the `zoomies` checkout.

- **He was right.** "Edit with AI" copied a text; the program then had to rewrite `project.json` by hand. It could not see the
  finished picture, was not told when Zoomies dropped a change, and could not make captions, undo or export.
- **Nine tools** (`shared/ai/tools.ts`): list, open and read recordings, look, edit, undo, captions, export, check a job. `look` draws
  single pictures with the code of the export (`engine/stills.ts`). `edit` does everything or nothing and names every mistake, such as
  zooms too close to each other, which used to be shortened without a word; it warns when a cut goes through a word.
- **Two ways in:** the command `zoomies.cmd` in the app's data folder, written at every start, which the pasted text names, so nothing has to
  be set up; and MCP, connected in Settings (Claude Code with one press, others by copying). Both are Zoomies' own program file started as
  Node, reach the app through a named pipe with a new name at every start, and start Zoomies when it is closed. No network port, no new package.
- **What they may not do:** record, delete, or work while Diego records or is live. A model is only downloaded after asking. The toast says who did what, with Undo.
- Long recordings are read in parts of 50,000 letters. Editing `project.json` directly still works.
- **Found by the new tests:** a change saved in another order of its fields was reported twice. Fixed.
- **Checked:** all tests, typecheck; `npm run check:agent` with the built and the packaged app: a wrong edit refused, pictures, captions, edit, export
  (length as announced), undo, starting a closed Zoomies. Claude Code 2.1.358 itself added it through the button in Settings, into a throwaway
  configuration, and its own check says "Connected". The command was also used from the pasted text's instructions alone, with one wrong edit and
  the corrected one, and the pictures were looked at.
- **Not checked:** a whole conversation in Claude Code with a real recording of Diego's (3c.1b), real speech, an hour-long recording,
  other programs than Claude Code, installing or updating Zoomies while an AI program is connected.

**Joined with 0.12.2 as 0.13.1** (2026-12-25, Diego: "add the speed work yeah"): the work above on top of `ad2825f`; only the version number and this log
clashed. 490/490 tests, typecheck, `check:agent` with the built and the packaged app. Packaged 0.12.2 and 0.13.1 in turns, twice each:
export 13.1 and 14.1 s against 14.1 and 13.7 s, ready to record 2.4 and 1.7 against 2.4 and 1.4 s, names of windows 1-14 against 1-5 ms: the same.

## Retire old lines and bring Zoomies to AI Home Lab — 2026-12-25 (Diego)

- Retired old branches (`redesign-0.4`, `zoomies`, `zoomies-agent`, pre-redesign `main`), the old `v0.2.0` release/tag, and remaining former-name/old-branch references so `main` (`0.13.1`) is the single active branch on `origin` (`github.com/diegosg-dev/zoomies`).
- Cloned and registered `Zoomies` on AI Home Lab (`211a9ae85466`, `/home/dev/.t3/projects/zoomies`) and set up a clean `C:\Users\diego\zoomies` checkout for this machine.

## The website catches up with the app — 2026-12-25 (Diego: "some stuff … not updated": AI, OBS, steering by hand, editing again)

- On branch `website` (folder `site/`), committed here, **not pushed and not deployed**. Same style.
- **New, and to be tried on the page:** "Not quite right? Just say so." (three example requests to an AI program, a timeline to
  change by hand, undo) and "Take the wheel. Even live." (Ctrl+Alt with wheel, drag and click, the three views, and what OBS gets a second later).
  They run the app's own planner, `ZoomSteering`, `StreamDirector` and `LiveFace`; the AI conversation is written for the page and says so.
- List of features, privacy and questions match 0.13.1. The page says openly that repeated sentences are not cut by themselves yet (3b.2).
- Checked: 19/19 tests (9 new), types, build; every new control used in Chromium at 1280 and looked at on 390 pixels, no errors, 60 pictures per
  second; the example edits pass the check of the app's `edit` tool. Not checked: Firefox, Safari, a real phone.
- **Found on the way:** while recording or live, only opening, captions and export are refused to AI programs. Reading, looking and editing
  still work, unlike the 0.13.0 entry says. The page only promises what is true.

## AI programs, repeated sentences, whole windows, things on top, chapters, styles — 2026-12-25 (Diego: "Please build all") — version 0.14.0

Made on the server (Linux, no screen, no Windows). Nothing below has run on Windows.

- **AI programs** are told what a viewer would notice about a cut (a word clipped, a zoom of which next to nothing is left), get a strip of pictures across
  a cut or zoom (`look` with `across`), know the playhead and what is selected, can stop a job, set everything the panels can, and undo after a restart.
- **Repeated sentences** (`captions/repeats.ts`): found when captions are made; the last attempt stays. Captions of recordings that begin quietly had wrong
  times, repaired (`settle.ts`).
- **Zooms frame the window, dialog or field** that was clicked (`planner/frames.ts`). Places and sizes of windows are recorded, never their titles.
- **On top** (`render/overlays.ts`, `engine/overlays.ts`, `main/adoptMedia.ts`): pictures and videos, also see-through ones, filling the video or a part of it. A copy goes into the
  recording's folder, converted if Chromium cannot play it. They begin and end at moments of the recording, so cuts move them along. Not used: their sound. A copy
  stays in the folder when it is taken off the video, so that this can be undone.
- **Chapters** (`edit/chapters.ts`): follow the cuts, are saved in the MP4 and come as lines for the description, with a word when YouTube would not show them.
- **Saved styles** (`recording/styles.ts`, `main/styles.ts`): everything about the look and nothing about one recording. One can be the usual one for new recordings.
- **14 wishes to judge AI programs** (`npm run score:ai`), three of them new for the last three points.
- The engine page may start workers made in the page itself (`worker-src blob:` in its security rule, only there): see-through videos need one. Without it
  every picture with such a video failed; only trying it in the real app showed that.

**Checked:** 576/576 tests, typecheck, build. Real voices: 10 of 10 repeats cut, none by mistake, none clipped, repeated after the last change.
In the real app here, with a made-up recording: a picture, a video, a transparent WebM and a transparent MOV on top, in preview, still pictures and exported MP4; chapters read
back from the MP4; moving, resizing, removing, undo, chapter flags, saving and using a style, "Said twice", the smallest window size, the export dialog.
**Not checked:** anything on Windows, above all the calls that ask where windows are, and the usual style after a real recording (unit tests only); the speed of an export with something on
top on a real graphics card; how well an AI program other than the author of the wishes does; when words *inside* a sentence light up; German beyond one example.
`check:agent`, `check:load`, `check:speed`, `check:stream` and `check:install` need Windows and were not run. No installer was built.
**Still open:** the list of topics with a key while recording (3b.4), live zooms on whole windows (3.3), whether an AI program may record (3c.1c, Diego).
The website (branch `website`) still says that repeated sentences are not cut; that is out of date once this is released.

## Topics while recording, live zooms on whole windows — 2026-12-25 (Diego: "yeah do what ever is needed next") — version 0.15.0

Made on the server (Linux, no screen, no Windows). 0.14.0 was pushed to the private `origin` first, so that it can be built on the PC.

- **Topics** (`recorder/topics.ts`, `main/topics.ts`, `renderer/topicsDialog.tsx`, `hud/main.tsx`): a plain text file, `topics.txt` in the app's data folder.
  The current one stands above the recorder bar with its notes, links and what comes next. Ctrl+Alt+N and Ctrl+Alt+B are taken only while recording with topics.
  Each becomes a chapter; one left within 3 seconds was only passed. AI programs read and write the list with the tool `topics`.
- **Live zooms** (`planner/liveCamera.ts`, `stream/director.ts`): use the window under the click, as the finished video has since 0.14.0, and stand still while it is all
  shown. A zoom gets wider for a larger window but not closer again until it ends, so that it does not go in and out. Zooms held by hand keep their closeness.
- The names in the start screen's bar go away below 1320 pixels: with every button that Windows shows, the bar had become wider than the window.

**Checked:** 589/589 tests, typecheck, build. In the real app here: writing the list, saving with Escape, the bar at five window widths with the buttons of Windows added by hand,
the topic card with a made-up state (look, link, next, hiding the notes). One click on a made-up dialog gives the same zoom live and recorded.
**Not checked:** anything on Windows: the two keys, the bar growing upwards, that the card stays out of the video, a real recording with topics, OBS, and the calls that ask
where windows are. `check:agent`, `check:load`, `check:speed`, `check:stream` and `check:install` need Windows and were not run. No installer was built.

## The website is clearer — 2026-12-25 (Diego: "after betatesting it was unclear some parts … make it more coherent")

- Branch `website`, two commits ahead of `origin/website`, **not pushed and not deployed**. Same style.
- **Which parts the testers meant was not said**, so the whole page was read like a first visitor. Found and changed: the order (by itself, change it, steer it),
  "camera" used for both zoom and webcam, demos without labels, OBS and Claude Code never explained, doing it yourself and asking an AI mixed up.
- Matches 0.14.0: the slip in the example is cut by the app's own `repeats.ts`; pictures on top and chapters are listed. Framing whole windows is not promised
  until it has run on Windows.
- Checked: 19/19 tests, types, build; every demo used in Chromium, no errors; no sideways scrolling at 340, 390, 820 and 1024 pixels.
  Not checked: Firefox, Safari, a real phone, and whether the testers find it clear now.

## Single-pass WebGL2 compositor, memory cuts, and low-end PC scaling — 2026-12-25

- **Single-pass WebGL2 scene compositor** (`src/shared/render/optics.ts`, `scene.ts`, `src/engine/render.ts`): background/shadow, screen (with crisp upscaling + motion blur), webcam (direct from `VideoFrame` texture with analytical rounded-rect/circle SDF, 4-tap downscale, shadow, mirror, border — no 1080p 2D intermediate copy), click ripples, cached cursor sprite, and cached caption pills now render in **one GPU draw call**, handed straight to `VideoFrame` with zero 2D blit. Separate 4-slot screen/webcam GPU texture pools and a global checked-size set eliminated synchronous `gl.getError()` stalls and texture thrashing across export lanes.
- **Planning, audio, and UI hot paths:** memoized `planScene` sub-plans (`scenePlan.ts`) and `EditorSession` zooms/views so style/audio sliders never recompute 60 Hz camera/bubble paths; reused cached bare background + quarter-res shadow in `surroundingsOf`; made `TimelineMap.toOld`/`toNew`, cursor click lookup, and active caption lookup O(log N); rewrote `protectActivity` from O(A×C) to O(A log A + C); added sliding prefix-sum RMS in `LoudnessMeter`, direct Node WAV loudness reading (`decode.ts`), per-bin `WaveformMeter` (`loudness.ts`), and single-path batched timeline waveforms (`timeline.tsx`); decoupled `Transport` and `Timecode` from 60–144 Hz playback ticks; skipped redundant preview redraws via `requestVideoFrameCallback` + `looksSame` (`player.ts`); throttled `MicMeter` (~16 Hz, zero DOM writes when silent); ran source listing in parallel with lazy `enumerateDevices`; deferred startup `captureEncoder` probe; parallelized post-recording `finalizeCapture`.
- **Memory & low-end PC scaling:** bounded `SceneKit.scratch` (LRU cap + zeroing canvas dimensions on eviction/dispose), disposed `PictureScreen` WebGL context on unmount, rendered `Zoomies Live` directly onto its WebGL2 `<canvas>` (1 video slot per track, releasing duplicate 2D surroundings after GPU upload), shrank `DelayedVideo` decode-ahead from 0.2 s to 0.06 s, added clean `close` handshake on `StreamWindow.stop()` to release decoders/VideoFrames/WebGL before destroy, lazy-opened the `Aim` overlay only while `Ctrl+Alt` is held (20 s idle destroy), disabled Chromium HTTP cache / out-of-process audio / unused browser features (`index.ts`), set `cache: 'no-store'` + 1 MB waveform chunks (`soundFile.ts`), shortened post-job engine idle timeout to 15 s (`engineClient.ts`), and added low-RAM/low-core caps across preview resolution, export lanes/queues/chunks, webcam resolution/bitrate (720p / 6 Mbps), 30 fps screen capture on <=2-core/<=4 GB PCs, single-thread libx264/filter buffers, and low-RAM software stream decode.
- **Measured on this laptop** (`npm run check:speed` and `npm run check:load`):

| | Before (baseline) | After |
|---|---|---|
| Start: buttons are there | 1.9 s | 0.34–0.72 s |
| Start: ready to record | 3.0 s | 0.39–0.77 s |
| Names of sources | 15 ms | 1–2 ms |
| Sources with thumbnails | 789 ms | 319–414 ms |
| Export with camera, 1080p60 (17.4 s) | 17.4 s (1.00×) | 9.4 s (1.86×) |
| Start screen (`check:load`) | 490 / 537 MB, 7.7% CPU, 6 procs | 468 / 520 MB, 2.2% CPU, 5 procs |
| Live for OBS (`check:load`) | 732 / 770 MB, 6.6% CPU, 8 procs (`GPU+` 392 MB) | 695 / 745 MB, 3.6% CPU, 6 procs (`GPU+` 335 MB), 60 fps, ready in 0.6 s |
| Back on start screen (`check:load`) | 542 / 628 MB (`GPU+` 325 MB) | 519 / 573 MB (`GPU+` 238 MB), 2.7% CPU |

- **Documented next step:** wrote `NATIVE-HELPER.md` covering the selective Rust/Win32/D3D11/WGC helper plan (Phase 1: thumbnails + start preview; Phase 2: native `Zoomies Live` window) for when we revisit pushing RAM under 350–450 MB.
- **Checked:** `tsc --noEmit`, `npm test` (606/606 tests across 76 files after rebasing onto 0.15.0, 4 new perf tests), `npm run build`, `check:speed`, and `check:load`.
- **Not checked:** real 5-minute webcam recording/export visual inspection, OBS itself, `check:stream` (takes the mouse), a physical 4 GB / 2-core PC, and NVIDIA/AMD GPUs.

## The website is live — 2026-12-25 (Diego: "push the website and put it live on my vps")

- `website` pushed at 9a9ec20 and the existing VPSAgent app `zoomies` rebuilt from it: https://zoomies.vps.sgdev.es. Settings unchanged.
  A push does not update the site: its webhook is off, so it needs a rebuild each time.
- The shop is still closed ("Not on sale just yet"). The "Before it goes public" list in `site/README.md` is still open.
- Checked on the live address in Chromium at 1280 and 390 pixels: every section is there, no errors, no sideways scrolling.

## Ask in the editor, a key after a mistake — 2026-12-25 (Diego: "very agentic for editing but controllable live and that it works filming easily too") — version 0.16.0

Made on the server (Linux, no screen, no Windows). This changes the earlier rule that Zoomies gets no place to ask an AI program.

- **Edit with AI** (`shared/ai/assistant.ts`, `main/agent/assistant.ts`, `renderer/askPanel.tsx`): a wish typed into the editor starts the user's own Claude Code
  (`claude -p`), without its own tools and with eight of Zoomies'. They are tied to the open recording (`cli.js mcp --only <name>`), so nothing said in a
  video can lead it to another one. The wish goes in through the standard input, never the command line. The next wish goes on with the same conversation until the
  recording is closed. All changes of one wish are one undo step, unless the user edits in between. Closing the recording or the app stops it.
- **Three ready wishes**, "For every video" (also told to connected programs, as `always_wanted`), and **First cut by itself**, off at first because it uses the user's limits.
- **Mistake key** (`recorder/mistakes.ts`): Ctrl+Alt+M or a button in the bar, which is 40 pixels wider. Cuts back to the last pause of at least 0.45 s with 1.2 s of talking
  after it; more than 30 s without a pause is only marked. An ordinary cut, so a double-click brings it back. `mistake_key` tells AI programs.
- Live zooms, views and topics are unchanged; an AI program still cannot record (3c.1c, Diego).

**Checked:** 607/607 tests, typecheck, build. `npm run check:ask` (new): the real app and the real Claude Code 2.1.358 with a stand-in for Claude's answers and a login of its own:
edits, pictures, another recording refused, the second wish, both ways of undoing, stopping. The panel and the recorder bar were looked at in pictures.
**Not checked:** anything on Windows, above all starting and stopping Claude Code there and the key during a real recording; **how good Claude's edits are**, because no real
request was made (it would have used Diego's limits); where real mistakes are cut; the first cut by itself after a real recording. No installer was built.
On this server Electron needed GTK from a temporary folder, and `check:ask` leaves out the title bar buttons of Windows when there is no screen.
The website does not mention any of this yet.

## The voice: noise, loudness, exact captions — 2026-12-25 (Diego chose "improve the sound") — version 0.17.0

Made on the server (Linux, no screen, no Windows).

- **Noise and loudness** (`audio/voice.ts`, `audio/voiceFile.ts`): makes `voice-1-….wav` next to `mic.wav`, which is never changed. Preview and export use it; until it is there the
  preview plays the recorded sound. About 20 s for an hour of sound here, and the file is as large as the recorded one. Both on by default, also for older recordings.
- **Noise** is only taken out when something can be heard between the words, because the filter makes laughs 3-7 dB quieter. It is FFmpeg's `arnndn` with the model
  "somnolent-hogwash" (300 KB, in the app). Two faults of that filter are worked around: it answers 10 ms late, and its last piece can be a loud bang.
  A very quiet voice is raised first; without that the filter took a quiet speaker for noise (words 9 dB down).
- **What it adds to the noise suppression that Chromium already does while recording**, measured through the real microphone path: a fan is mostly gone already; typing is not, and gets
  about 8 dB quieter.
- **Loudness**: -16 LUFS. Before, recorded voices were at about -22, some far below.
- **Found and fixed:** the export had a microphone with one channel 3 dB quieter than the preview. True for every export so far.
- **Exact captions** (`captions/transcriber.ts`): the speech program is now asked for its exact times (`-dtw`, 7 % slower). Repeated sentences are cut with them as well.
- **"Um" is not cut**, see roadmap 2.3b.

**Checked:** 629/629 tests, typecheck, build. Models compared on read speech with typing and fans (PESQ, STOI); laughs and quiet speakers in the AMI recordings (CC BY 4.0). `check:speech`:
10 of 10 repeats cut, none by mistake, none clipped, 16 of 436 words wrong (14 before). In the real app: noise found and removed, both switches while playing, an
export at -16.6 LUFS.
**Not checked:** anything on Windows, and nobody has *listened*: all of this is measured. Diego's own voice and microphone. Speech with music, singing. An hour in the app.
`check:agent`, `check:ask`, `check:load`, `check:speed`, `check:stream` and `check:install` were not run. No installer was built.

## The agent finishes the edit — 2026-12-25 (Diego: "lean in more to the agentic side for the editing and coherency") — version 0.18.0

Made on the server (Linux, no screen, no Windows).

- **Two lines are one again:** the speed work and the updater from GitHub (made on 0.15.0) and 0.16-0.17. Six files were in conflict. On the way: the updater now refuses `..\` on every system.
- **`check_video`** (`ai/review.ts`, `ai/badCuts.ts`, `captions/takes.ts`), a new tool: goes through the whole finished video and lists sentences said twice however far apart, mistake keys
  that cut nothing, sounds that are no words, cut words, jumps, long pauses, clicks out of the picture or under the small camera; and gives the text as a viewer hears it.
- **The camera for a while** (`cameraMoves` in project.json, `camera_moves` for programs): corner, size, away, closer to the face, for a stretch. At a cut a closer picture is there at once.
  In the editor: Camera, with a part chosen in the timeline.
- **Wishes:** "Fix my mistakes" and "Direct the camera" are new, "Make a first cut" also chooses takes, directs the camera and checks itself. Zooms and views chosen while filming are hints for it, not rules (Diego). A new recording opens with Ask, if Claude Code is there.
- **Three faults repaired:** the mistake key said "Left out" also when nothing was cut (now "Marked", and the timeline shows red when it is still in); the spoken language can be chosen;
  correcting a word by hand keeps the highlight when the number of words stays the same.

**Checked:** 666/666 tests, typecheck, build. `check:ask` with the real app and Claude Code, answers from a stand-in. The WebGL and the ordinary drawing of the new camera places compared
in software: on average at most 0.24 of 255 apart. Two new wishes in `score:ai` (17 now), both solved, but by the Claude that wrote them.
**Not checked:** anything on Windows; how well Claude edits a real, loosely filmed recording (no real request was made, it would have used Diego's limits); the thresholds for coughs and takes said
twice on real speech; the speed work together with 0.16-0.17 on the laptop. `check:agent`, `check:load`, `check:speed`, `check:stream`, `check:install` and `check:speech` were not run. No installer was built.

## Rounds: comments, hand edits and a memory — 2026-12-25 (Diego: "comments on a certain point and then we give it back and it runs another loop of improvement") — version 0.19.0

Made on the server (Linux, no screen, no Windows).

- **Two standard requests** (`ai/standard.ts`), the same every time: "Make a first cut" in eight steps, and "Next round". The buttons, "First cut by itself", other AI programs
  (as MCP prompts) and the command (`help first_cut`, `help next_round`) all use this one text.
- **Comments** (`comments` in project.json): M or the button writes one at the playhead or for what is selected; pins in the timeline, a list under Ask. Claude answers each one,
  and only then it is done. Undoing the round opens them again. A comment written since does not keep Claude from taking its own edit back.
- **Hand edits count** (`ai/changes.ts`, `ai-left.json` in the recording's folder): after every edit Zoomies keeps what the AI program left; `changed_by_user` in `get_recording`
  says in words what is different now, also from earlier rounds and after a restart. Programs that write project.json directly, without the tools, look like the user here.
- **What you like** (`ai/preferences.ts`): a list instead of the text "For every video", whose lines are taken over. The new tool `preferences` lets Claude add, change and remove; it is told to use
  only what the user said about videos in general. Every change is shown, with who noted it.

**Checked:** 681/681 tests, typecheck, build. `check:ask` with the real app and Claude Code, answers from a stand-in: comment, hand-made zoom, next round, answer, preference, undo.
A new wish in `score:ai` (18 now), solved by the Claude that wrote it.
**Not checked:** anything on Windows; how well Claude really works through comments and whether it notes the right preferences (no real request was made, it would have used Diego's limits).
`check:agent`, `check:load`, `check:speed`, `check:stream`, `check:install` and `check:speech` were not run. No installer was built.

## Updates without choosing a folder — 2026-12-26 (Diego: "Shouldn't it be automatically done?") — version 0.15.1

- With nothing chosen, Zoomies looks for updates in the `dist` folder it was built into, if this computer has it. A choice in the settings still wins.
- **Fixed:** updating failed with "Failed to uninstall old application files" while an AI program was connected. Its one `cli.js` process stayed open and
  electron-builder's check counts a single process as none. `build/installer.nsh` now closes it first. The AI program has to connect again afterwards.
- **Checked:** 607/607 tests, typecheck, build. The installed 0.15.0 really updated itself to 0.15.1 with that process open and opened again; the new one found its
  folder by itself. Not checked: installing on quit without pressing the button, `check:install` (refuses while Zoomies is installed). No zip was built.

## Settings as a page of its own — 2026-12-26 (Diego: "a fully professional and custom settings menu") — version 0.15.2

- Settings fill the window, with a list on the left: Recording, Camera and sound, Videos, AI programs, Shortcuts, Updates and about. New there: automatic zoom, live view,
  microphone, computer sound and camera, which so far were only on the start screen. Escape or Back leaves.
- Where updates come from is no longer shown or asked anywhere, and update messages do not mention it. `updateSource` remains in the settings file for the public release (5.2b).
- **Fixed:** an update on closing was missed when an AI program started its `cli.js` again during the installation (seen once, then recreated: hidden error box, old version
  intact). The installer now closes it for as long as it runs, and never waits on a box nobody sees.
- **Checked:** 607/607 tests, typecheck, build. All six pages in the real app, also at the smallest window size; no errors. 0.15.1 found 0.15.2 by itself and installed it on
  closing, on the second try; the first was the miss above. After the fix the recreated collision installs in 46 s. Not checked: `check:install`, choosing a folder, connecting Claude.

## The speed work checked, and what a round has changed — 2026-12-26 (Diego: "start building it and actually doing what it says") — version 0.20.0

Made on the server (Linux, no graphics card, no Windows).

- **The speed work (9e89be0) had four faults** that all 681 tests let through. Found by running every rewritten function against the code before it, with the same random input. Repaired, each with a test:
  - A zoom made by hand that lasts to the end of the video slowly drifted out over its whole length instead of standing still.
  - The live picture could show half of one picture and half of the next after its window had been behind.
  - The noise floor for cutting silences was wrong in 6 % of random cases, by up to 5 dB (`nthSmallest`).
  - The export no longer opened videos on top that are QuickTime or Matroska inside but called .mp4 or .webm.
- **`npm run check:picture`** (new, about 10 s): compiles the real shaders in a browser and compares 25 scenes with the canvas; `AGAINST=<folder>` compares with another version as well.
  Broken on purpose in four ways, it noticed each one. The shaders of 9e89be0 draw the same as before, at most 1 of 255 apart.
- **What a wish has done** (`ai/summary.ts`): under every answer in Ask, the number of cuts, zooms and so on, the old and new length, and a line for each change, with the words that were
  cut. A click goes there, a second early. What the user changed meanwhile is left out. Undoing a wish, also an earlier one, says "Taken back".

**Checked:** 708/708 tests, typecheck, build. `check:picture`. `check:ask` with the real app and Claude Code, answers from a stand-in; one step of it waited too short for the save and now waits 1 s.
The MCP part of `check:agent`, changed for Linux in a temporary copy, with a real export by this version and by the one before the speed work.
**Not checked:** anything on Windows; whether the shaders are *faster* on a real graphics card (`check:speed` there); the summary of a real first cut with dozens of changes.
`check:load`, `check:speed`, `check:stream`, `check:install` and `check:speech` were not run. No installer was built.
**Merged afterwards** (Diego said yes): 0.15.1 and 0.15.2 from GitHub. All of it together is 0.20.0; 0.16.0 to 0.19.0 were steps on the server and never had an installer. The settings are the new page; the mistake key and what "Edit with AI" needs and sends were carried over into it.

## Live zooms that stay calm, and a way out — 2026-12-26 (Diego: "the live version was so bad that it was unusable … how I go out of it") — version 0.15.3

- Measured on Diego's 190 s recording by playing its mouse to the live camera (`npm run judge:live -- <recording folder>`, only reads), next to the zooms an AI program made and Diego liked:

| | Before | Now | Edited by AI |
|---|---|---|---|
| Zooms / moves to another place | 6 / 20 | 7 / 2 | 7 / 0 |
| Picture in motion | 59 s | 28 s | - |
| In or out at the same time as the edit | 63% | 71% | |
| Same part of the picture, when both are zoomed | 53% | 71% | |

- **Where** (`planner/liveCamera.ts`): a page that fills the screen gets 1.6x from its middle instead of 2x at the click; dialogs and small windows are still shown whole.
  The camera stands still while the pointer points and clicks inside the picture, and follows only when it stays outside.
- **Out by itself:** a click on tabs, toolbar or taskbar, or scrolling for 0.8 s.
- **Fixed, out by hand:** Ctrl+Alt+Z, the button in the bar, and clicks in the live view or with Ctrl+Alt only knew zooms made by hand, so during an automatic zoom they
  zoomed in. Now they lead out. Live, the camera then leaves the user alone for 10 s. The page "Ready for OBS" says which keys zoom.
- Four expectations in `liveCamera.test.ts` were changed on purpose (2x at the click, following sooner); six new tests.
- **Checked:** 613/613 tests, typecheck, build, the replay above. Installer built (no zip), its checksum fits `latest.yml`. The packaged app started and went live in 1 s
  with a test profile (`check:load`), three times: 60 pictures per second in two; in the first the reading was blank once, 13 s in, cause unknown, not seen again.
- **Not checked:** the new zooms and the way out by hand in the running app, OBS, `check:stream` (takes the mouse), installing the update. The rules were tuned on this one recording.

## What the first pass should learn from the AI edit — 2026-12-26 (Diego: "note what the changes were and how the first pass should perform this job by itself")

- Written down in `FIRST-PASS.md`, with steps in `ROADMAP.md` 3a. No code was changed.
- Diego: "the audio is not synced". Measured: sound, pointer and screen agree; the webcam picture is about 0.24 s late against the voice. For his video corrected in a copy
  (`webcamOffsetSec` -0.295 -> -0.533) and exported again; the face in it is 233 ms earlier. His recording itself still has the old value, and new recordings will have the fault until 3a.1.
- Made for him: a video of six moments with no zooms, with the live camera (replayed with `judge:live`, its resting places set as zooms) and with the AI edit.
- **Not checked:** by ear and eye whether the lips fit now; other recordings, where the delay may be different.

## 0.15.3 and 0.20.0 together — 2026-12-26 (Diego: "update my version to the latest install") — version 0.20.1

- 0.20.0 was on GitHub and had never been built for Windows; the calm live camera of 0.15.3 was only on Diego's laptop, not committed. Put together on the branch `first-pass`; clashes only in
  version numbers, logs and two constants in `main/recording.ts`.
- Looked for other work left out: `perf-and-memory` came in earlier as 1aa0a00 and f444890, the unsaved changes in the worktree `main` are the same as 1959b79. Only the website stays on its own branch.
- **Checked:** 719/719 tests, typecheck. What was checked of the finished build is in the report of that day.

## Planned videos, also by AI programs — 2026-12-27 (Diego: "allow agents to create the video ideas … a sort of video management thing inside zoomies") — version 0.21.1

- **Planned videos** on the start screen, above the recordings: title, idea, topics, and idea / planned / filmed / published. Kept in `plans.json` beside the settings; a damaged file is never written over.
- **Two tools** over MCP and as commands: `video_plans` reads, `plan_videos` adds, changes and says which is filmed next. All or nothing, no title twice, the answer has what was replaced. Programs can remove plans too (Diego, same day); the answer then has all that was in them. Recordings stay.
- **Film next:** the recorder shows the topics of that plan, also in the tool `topics`; the old list of topics is used when none is next. The finished recording gets the title and is noted in the plan, and `get_recording` says what it was meant to be.
- Not in "Edit with AI": that only reaches the open recording. Recordings recovered after a crash are not linked to their plan.
- **Checked:** 773/773 tests, typecheck, build, `check:agent` with the new tools in the real app. In the real app by script: writing a plan, a change from elsewhere while it is open, Film next, and a 6 s recording of a test window that ended up in its plan with its title. **Not checked:** Claude Code inventing ideas by itself, the topics on screen while filming a plan, installing 0.21.1 over 0.21.0. The packaged app passes `check:agent`.

## A page for each planned video — 2026-12-27 (Diego: "should have a custom view before filming. like an editor and viewer no just a popup") — version 0.21.2

- A planned video opens as a page instead of a popup. Left: title, how far it is, what it is about, topics as cards or text. Right: the topic as it is seen while filming, large, with
  links that open and snippets that copy, Back and Next, all topics in order, and what was filmed for it. The viewer follows the card or line that is being written.
- **Film this** leads to the recorder with that plan as the next recording; the start screen now says "Next recording: …" under the recorder. The cards of plans also name their topics.
- The list of topics without a plan is still a popup. Links from a plan open only when they are http or https.
- **Checked:** typecheck, build, all tests, and the page in the real app by script, also in the smallest window. **Not checked:** a recording made from the new page, a real link opening in the browser.

## Exports for other editing programs — 2026-12-26 (roadmap 2.5) — version 0.21.0

Made on the server (Linux, no graphics card, no Windows). The open steps before 2.5 need a real Windows computer or Diego.

- **"For another editing program"** in the export window, off at first; `steady` in the tool `export`. The file then has a constant frame rate: a picture that looks like the one before is
  written again, but not drawn again. Without it exports stay as they were.
- **`npm run check:export`** (new, about 10 s without the build): exports a recording with flashes and beeps through the window, both ways, and reads the files like a program that counts pictures.
  Usual: up to 33 s apart after 38 s, because the screen hardly moves. Constant: 5 ms, the same from start to end, with nine silences cut out.
- **What it costs**, encoding on the processor: a still screen 1.12 -> 1.30 MB and 1.3 -> 2.2 s. With camera and zooms (20 s) 16.2 -> 16.3 MB; 28 -> 31 s at 60 fps, 16 -> 22 s at 30 fps, one run each.
- **In Blender's video editor** (4.2, picture on its timeline, sound measured in the file): both kinds have every flash on its beep. So programs that read the times are fine with the usual export too.

**Checked:** 709/709 tests, typecheck, build. Both kinds show the same pictures: identical at 30 fps, at 60 fps never below 48 dB.
**Not checked:** DaVinci Resolve and Premiere; the graphics card's encoder, whose time and file size will differ; anything on Windows.

## A menu instead of scrolling — 2026-12-28 (Diego: "having to scroll down to see the planned videos and the recorded ones, maybe a menu") — version 0.22.0

- **Record, Planned and Recorded** are in a menu on the left, with Settings below. Record fits its window without scrolling; the bar has what is chosen before each recording, and a
  smaller row below it has auto zoom, live view, countdown and Go live. The editor, the settings and the page of a plan still have the whole window.
- **Planned** says how to write a plan by hand; the button "Connect your AI" leads to the AI programs in the settings (Diego: "less agentic", with a reminder that AI can be connected).
- **Recorded** can show all, those to finish, or the exported ones. An export is noted in `card.json` from now on; what was exported before counts as not exported.
- The constant frame rate export of 0.21.0 was only on one computer until now; it is merged with the speed work of 0.21.x in `src/engine/render.ts`.
- **Checked:** all tests, typecheck, build. In the real app on Linux: `check:export` and `check:ask`. In a browser with made-up data: no scrolling on Record from 980 × 640 to 1920 × 1080, also with
  long names; every way through menu, plans, settings and back. **Not checked:** Windows, a recording of a real screen, installing over 0.21.2.

## Release v0.22.0 — 2026-12-28 (Diego: "do the release")

- On the releases page of the private repository: installer, zip and `latest.yml`. Built on Linux with `CI=1`, so no local path is inside. Not signed.
- There is no wine here, which electron-builder needs to write the uninstaller. Its own `UninstallerReader` (its way on newer Macs) did that step instead, through a stand-in for `wine`.
- **Checked:** 771/771 tests and typecheck on a clean `npm ci`; the checksums inside installer and uninstaller, all packed files, the packed app is the same as the build, `latest.yml` fits.
  **Not checked:** installing, updating, uninstalling and starting it on Windows (`npm run check:install` there).
- An installed Zoomies does not find this release by itself: the repository is private (roadmap 5.2b, 5.2c).

## Hide, speed up waiting, and shorts — 2026-12-29 (Diego: "the blur and 2 and 3") — version 0.23.0

Made on the branch `blur-speed-shorts`; merged and released the same day.

- **Hide:** boxes over the recorded screen (`hidden` in `project.json`), drawn with H. Of each only a few averaged colours are left, at most eight along the longer side, painted over the place first,
  so nothing can be calculated back. It is taken out of the picture before anything is drawn from it: zoom, magnifying glass, motion blur, blurred background, shorts, and the pictures AI programs get, also raw ones.
  A new box holds for the whole recording unless a part is marked: forgetting to end it is safe. It does not follow scrolling, and `video.mp4` in the recording's folder still has everything.
- **Speed up waiting:** `speeds` in `project.json`, 2 to 16 times, silent. A wait is at least 4 s without speech, computer sound, clicks, typing, scrolling or a moving pointer, as far as it is still in the video. Pauses
  inside of a faster part are not cut out. Nothing goes by faster by itself; it takes a press or a wish.
- **Shorts:** a short is a recording of its own, `<recording>-short-1`, with the same times. The large files are shared on the disk (hard links, or copies where that does not work), so either can be deleted.
  "Make it a short" in Edit with AI, which turned the long video into one, is now "Make shorts", which leaves it alone.
- **AI programs:** `speeds`, `hide` and `unhide` in `edit`, the new tool `make_short`, and waiting in `check_video`. In Edit with AI, Claude reaches the open recording and shorts of it, nothing else.
- **Checked:** 798/798 tests, typecheck, build. `check:picture`: the graphics card's drawing hides the same as the canvas. In the real app on Linux with the new `check:hide`: a box drawn with the mouse, 28.5 s of waiting in
  1.8 s that the preview plays through with the right picture before, in and after it, a short, and the exported file, in which nothing can be read there and the sound goes on after the wait where it should. `check:export` and `check:ask` as before.
- **Not checked:** anything on Windows or with a graphics card, how smooth the preview is at 16 times with a large real recording, how well waiting is found in real recordings, and which parts the real Claude picks for shorts.

## Release v0.23.0 — 2026-12-29 (Diego: "merge and release")

- On the releases page of the private repository: installer, zip and `latest.yml`. Made the same way as 0.22.0: on Linux with `CI=1` and the stand-in for `wine`. Not signed.
- **Checked:** 798/798 tests and typecheck on a clean `npm ci`; the checksums inside installer and uninstaller, all packed files, the packed app is the same as the build, `latest.yml` fits, and the uploaded files are the ones made here.
  **Not checked:** installing, updating, uninstalling and starting it on Windows.

## Public repository, own license, updates that arrive — 2026-12-29 (Diego: "update button is not working", "make the repo public with an insane license") — version 0.23.1

- **Cause:** released copies had no place to look for updates: no folder of their own, and a private repository. "Check now" could only fail.
- **Fixed:** with nothing chosen and no build folder, Zoomies looks at the public GitHub releases (`RELEASES`). 0.22.0 and 0.23.0 do not know it: 0.23.1 has to be installed by hand once.
- **`LICENSE.md`:** reading and running the official app is allowed, nothing else; videos belong to who makes them; the parts of others keep their own licenses. `package.json` said MIT by mistake.
  Not looked at by a lawyer.
- **Before going public** the history of all branches and tags was searched for keys, passwords, private mail addresses and recordings: none found.
- **Going private again** stops updates for every installed copy, see roadmap 5.2b.
- **Checked:** 798/798 tests and typecheck on a clean `npm ci`; the checksums inside installer and uninstaller, all packed files, the packed app is the same as the build and has no local path in it.
  Built on Linux with `CI=1` and the stand-in for `wine`, not signed. **Not checked:** anything on Windows, so also not a real update with the button there.

## Screenshots of Zoomies itself — 2026-12-29 (Diego: "support to take screenshots of the app", "It doesnt allow it. Before recording") — version 0.23.2

Made on the branch `app-screenshots`; merged and released the same day.

- **Cause:** the main window was kept out of every capture all the time, so Windows left it out of screenshots too.
- **Now** (`src/main/shield.ts`) it hides only from the moment a recording or stream begins until it is over. The countdown, recorder bar and other small windows stay hidden as before.
- **The preview on the start screen** would show Zoomies inside of Zoomies without end when a whole screen is chosen and Zoomies is on it. There it is now a still picture, taken while Zoomies hides for a moment, and
  taken again when you come back to Zoomies or move it. A screenshot in just that moment (usually under a second) still leaves Zoomies out. Windows, and screens Zoomies is not on, are shown running as before.
- **Checked:** 806/806 tests, typecheck, build. In the real app on Linux, with every call written down: not hidden on the pages, hidden before the capture starts, visible again after the stop, and the recording is there. `check:hide` as before.
- **Not checked:** anything on Windows, where this matters: a real screenshot, that the finished recording has no Zoomies in it, and the still preview (TRY-ON-WINDOWS.md 1b).

## Release v0.23.2 — 2026-12-29 (Diego: "merge and release")

- On the public releases page: installer, zip and `latest.yml`. Made the same way as 0.23.0: on Linux with `CI=1` and the stand-in for `wine`. Not signed. The first release an installed 0.23.1 can find by itself (roadmap 5.2c).
- **Checked:** 806/806 tests and typecheck; the checksums inside installer and uninstaller, installer and zip hold the packed app, which is the same as the build and has no local path in it, and the uploaded files are the ones made here.
  **Not checked:** installing, updating, uninstalling and starting it on Windows.

## Camera in the dual-screen live view — 2026-12-29 (Diego: "when we are filming the video with dual screen, why isn't the camera showing up in the preview?") — version 0.23.3

- **Cause:** the dual-screen live view (`src/liveView/main.tsx`) only rendered the screen capture feed, never received the active webcam in `LiveState`, and ignored `hud.view`.
- **Now** (`src/liveView/webcam.ts`, `src/liveView/main.tsx`, `src/main/recording.ts`): once the recorder has opened the camera, the live view opens a shared stream using the recorder's exact resolution and frame-rate constraints (matching the chosen camera by label across its own session partition) and releases it immediately on cancel, restart, stop, or close.
- **Views in the live view:** shows the corner bubble in screen view, equal-height side-by-side in `side` view, full frame in `face` view, keeps the screen visible on the "Whole screen" tab, and adds the three view buttons to the live view header.
- **Checked:** 815/815 tests (104 files), typecheck, build, and headless Chromium verification of the built `liveView` page across no-camera, waiting-for-recorder, label-matched camera open, `screen`/`side`/`face` layouts, header fit at 760 px with Presenter open, and track release on finishing.
- **Not checked:** camera sharing with a real webcam driver on Windows (TRY-ON-WINDOWS.md 1c).

## Release v0.23.3 — 2026-12-29 (Diego: "push to main do some checks and release")

- On the public releases page: installer, zip and `latest.yml`. Built on Linux with `CI=1` and the stand-in for `wine`, not signed.
- **Checked:** 815/815 tests and typecheck on a clean `npm ci`; headless Chromium verification of the built live view; `latest.yml` sha512 and size; `app.asar` matches all 44 built files with no local path in it; zip CRC and required binaries; installer and embedded uninstaller NSIS CRC32 and embedded `app-64.7z`; and uploaded release asset sizes and digests match the local files.
  **Not checked:** installing, updating, uninstalling, and real webcam sharing on Windows.

## Antigravity CLI (`agy`) support for editing videos — 2026-12-29 (Diego: "Add support for AGY to edit the video") — version 0.23.4

- **In the editor ("Edit with AI"):** finds both Claude Code (`claude`) and Antigravity CLI (`agy`, including `%LOCALAPPDATA%\agy\bin` on Windows and `~/.local/bin` on macOS/Linux), uses whichever is installed automatically, and offers a switcher in the Edit with AI panel and Settings → AI programs when both are installed.
- **How `agy` runs** (`src/shared/ai/assistant.ts`, `src/main/agent/assistant.ts`, `src/main/agent/setup.ts`): starts `agy --input-format stream-json --output-format stream-json --disable-slash-commands --settings ...` with the wish on stdin, writes a recording-scoped `.agents/mcp_config.json` (`zoomies_editor`, `--only <recording>`, eager tools), trusts that folder via session-only `--settings` while allowing `mcp(zoomies_editor/*)` and denying shell/file-write/web/global-`zoomies` tools, streams tool progress, resumes per-recording conversations via `--conversation`, and resets sessions when switching AI programs.
- **Connect from Settings → AI programs:** adds a one-click **Connect** button for Antigravity (`agy mcp add -e ELECTRON_RUN_AS_NODE=1 zoomies -- ...`, shared across Antigravity CLI, App, and IDE) and maps Antigravity MCP client names to `Antigravity` in `src/shared/ai/mcp.ts`.
- **Checked:** 821/821 tests (104 files), typecheck, and build on a clean `npm ci` (including unit and fake-CLI process tests for `agy` stream-json events, session resume/isolation, MCP config, settings, and error handling).
- **Not checked:** running against a real `agy` installation on Windows (TRY-ON-WINDOWS.md 1d).

## Release v0.23.4 — 2026-12-29 (Diego: "release this")

- On the public releases page: installer, zip and `latest.yml`. Built on Linux with `CI=1` and the stand-in for `wine`, not signed.
- **Checked:** 821/821 tests and typecheck on a clean `npm ci`; `latest.yml` sha512 and size; `app.asar` matches all 44 built files with no local path in it and includes the AGY code; zip CRC (113 entries) and required binaries; installer and embedded uninstaller NSIS CRC32 and embedded `app-64.7z`; and uploaded release asset sizes and SHA-256 digests match the local files.
  **Not checked:** installing, updating, uninstalling, and running against a real `agy` CLI on Windows.

## Clearer, everywhere — 2026-12-29 (Diego: "The app has some quirks and it's confusing … make the ui better and more usable") — version 0.24.0

Made on the branch `clearer-ui`; merged and released the same day.

- **Editor:** the names of the panels are always there (below 932 px of height, so also in the window Zoomies opens with, there were only ten icons), in groups. "Ask" is now "Edit with AI" like its button, "On top" is "Media".
  New panel **Cuts**: cutting by hand, pauses, repeated sentences and waiting, which were spread over Sound and Captions. Each row of the timeline has its name.
- **Cutting can be found:** a button "Cut" (key X) marks 2 s at the playhead, its ends can be pulled, and X again cuts. Before, only dragging over the sound led there.
- "Saved" beside the name, a list of all keys behind the question mark (some were in no list), and buttons for the scale of the timeline.
- **Record:** every input says its name and On or Off, auto zoom and live view are switches, the countdown shows its choices, no scrolling with a planned video, which was named twice. Key hints now include the one for mistakes.
- **Planned:** "Up next" and "Make it next" instead of "Filmed next" and "Film next". **Recorded:** "Not exported" instead of "To finish", the name opens it too, a search from nine recordings on.
- **Export:** the folder can be changed there; "Motion" is "Frame rate".
- **`npm run check:ui`** (new, about 20 s without the build): the real interface in a browser at four window sizes, with a stand-in for Electron (`scripts/ui-stand.ts`), because the app cannot start here at the moment: `libgtk-3.so.0` is missing.
- **Checked:** all tests, typecheck, build, `check:ui`. **Not checked:** the app itself, so also not `check:hide` (its way to "Speed up waiting" is changed to the new panel), `check:ask` and `check:export`; anything on Windows.
  The recorder bar and the live view are as they were.

## Release v0.24.0 — 2026-12-29 (Diego: "merge and release")

- On the public releases page: installer, zip and `latest.yml`. Built on Linux with `CI=1` and the stand-in for `wine`, not signed.
- **Checked:** 817/817 tests and typecheck; `check:ui` on the released build; `app.asar` matches all 44 built files with no local path in it; the installer's `app-64.7z` and the zip hold the packed app (zip without `elevate.exe`, as always);
  NSIS CRC32 of the installer; `latest.yml` sha512 and size; uploaded sizes and SHA-256 digests match the local files; the public update address answers with 0.24.0.
  **Not checked:** the app itself, and installing, updating and uninstalling on Windows (TRY-ON-WINDOWS.md 1e).

## More tools, more editing, more to record — 2026-12-29 (Diego: "Support more mcp tools and better editing agency all around. And support for more diverse recording")

Made on the branch `agent-tools-and-sources`; merged and released the same day as 0.25.0.

- **AI programs:** six new tools: `search` (what was said, in all recordings), `listen` (loudness, speed and pauses per sentence), `import_video`, `make_version`,
  `styles`, `save_picture`. `look` and `save_picture` take `try`: edits that are shown but not made. `edit` has texts, marks and the loudness of a part.
- **Editor:** panel "Text" (key T) with texts, arrows, frames and spotlights, drawn on the picture and with a row in the timeline; loudness of a marked part;
  a caption line can be cut out, a word replaced everywhere; Duplicate; the export window can save one picture.
- **Recording:** a part of a screen, only the camera, and importing a video that was made elsewhere. Zoom, live view and "Go live with OBS" are away where they make no sense.
- **Left out on purpose:** an AI program that starts a recording (ROADMAP 3c.1c, Diego decides); names of windows for AI programs (never recorded, PLAN.md);
  music, joining recordings and timelines for other editors (not asked for, on the roadmap).
- **Checked:** 860/860 tests (109 files), typecheck, build, `check:ui` (37 checks, new ones for all of this) and `check:picture`.
  A camera-only and an imported upright video (10 bit HEVC, as from a phone) were made from test pictures and really exported: the text is in the right place,
  and the silenced part is silent.
  **Not checked:** the app itself, which cannot start here (`libgtk-3.so.0` is missing), so also not `check:hide`, `check:ask` and `check:export`; recording a part of a screen
  or only the camera on Windows, and the file windows for import and pictures (TRY-ON-WINDOWS.md, 0000).

## Release v0.25.0 — 2026-12-29 (Diego: "merge and release")

- On the public releases page: installer, zip and `latest.yml`. Built on Linux with `CI=1` and the stand-in for `wine`, not signed.
- **Checked:** 860/860 tests and typecheck on a clean `npm ci`; `check:ui` on the released build; `app.asar` matches all 44 built files with no local path in it; the installer's `app-64.7z` and the zip hold the packed app
  (zip without `elevate.exe`, as always); NSIS CRC32 of installer and uninstaller; `latest.yml` sha512 and size; uploaded sizes and SHA-256 digests match the local files; the public update address answers with 0.25.0.
  **Not checked:** the app itself, recording a part of a screen or only the camera, and installing, updating and uninstalling on Windows (TRY-ON-WINDOWS.md, 0000).

## Voiceover section and takes — 2027-01-02 (Diego: "add a voice filming, voiceover... functionality", "can it be a functionality say a new part?", "push it to main and new release") — version 0.26.0

Made on the branch `voiceover` from `main` (0.25.0 + PR #1); merged and released as 0.26.0.

- **Left menu:** added **Voiceover** as its own section with tabs for **Videos** and **Plans**, **Import a video** (opening directly into Sound + Voiceover), and standalone **Record voice** (saved as a plan for reuse).
- **Planned videos:** plans can hold a voiceover take (`take?: string`), recorded from **Voiceover → Plans** or from the plan's title bar while reading its topics/notes, and reused inside any video's Voiceover dialog.
- **Editor & export:** record a replaceable voiceover (up to 5 minutes) starting at the playhead while the video plays muted, review/retake before saving, adjust Voiceover volume separately in **Sound**, preview aligned with the edited timeline, keep the take when duplicating a recording, and mix it after cuts on export (including silent videos).
- **Checked:** 865/865 tests (110 files, including 5 new tests in `src/main/narration.test.ts`), typecheck, build, and `check:ui` (41 checks including Voiceover standalone recording, saving under Plans, opening a video into Voiceover, and recording/saving a take into `project.json` with Chromium's simulated microphone).
  **Not checked:** physical microphone capture, preview playback, and installing/updating on Windows (`TRY-ON-WINDOWS.md`, 00000).

## Release v0.26.0 — 2027-01-02 (Diego: "push it to main and new release")

- On the public releases page: installer, zip and `latest.yml`. Built on Linux with `CI=1` and the stand-in for `wine`, not signed.
- **Checked:** 865/865 tests and typecheck on a clean `npm ci`; `check:ui` (41 checks including Voiceover standalone recording, saving under Plans, and recording/saving a video voiceover); `app.asar` matches all 44 built files with no local path in it; the installer's `app-64.7z` and the zip hold the packed app; NSIS CRC32 of installer (`b0a49ebb`) and embedded uninstaller (`412d35ef`); `latest.yml` sha512 and size; uploaded sizes and SHA-256 digests match the local files; the public update address answers with `0.26.0`.
  **Not checked:** physical microphone capture, preview playback, and installing, updating and uninstalling on Windows (`TRY-ON-WINDOWS.md`, 00000).

## Less memory: a small native program for Windows — 2027-01-02 (Diego: "SPEED 10X IMPROVEMENT AND RAM USAGE", "merge to main")

Made on the branch `speed-and-native`; merged into `main`, **not released**.

- **`native/` (Rust) makes `zoomies-native.exe`:** pictures of the sources, the picture on the start screen, the level of the microphone, and the window "Zoomies Live" for OBS.
  The camera stays in TypeScript and sends its position for every picture. Without the program everything runs as before. `npm run build:native` on Windows;
  `ZOOMIES_NATIVE_LIVE=0` uses the old window for OBS, `ZOOMIES_NATIVE_HELPER=0` turns all of it off.
- **Measured on Diego's laptop** (`check:load`, off and on, average / peak): start screen 469/526 → 364/404 MB, live 696/765 → 333/338 MB, start screen after live 550/586 → 347/376 MB.
  Export 1080p60 with camera: 2.60x as fast as playing it (1.86x on 2026-12-25).
- **Fixed, Ctrl+Alt:** a click did nothing when Windows lost its press, which happened once the aiming window had been hidden and shown again.
- **Checked:** 870/870 tests, typecheck, build, 7/7 Rust tests; `check:stream` on the laptop with the new and the old window, all ok.
- **Not checked:** the webcam in the new window with a real camera, OBS itself, NVIDIA and AMD.
- **Before the next release:** `zoomies-native.exe` has to be in `.tools/win/native`. It is not in git, and an installer built on Linux without it silently uses the old window.
- **Open:** the new window keeps 64 pictures for the delay of 1 s. On a screen with 120 Hz or more that may be too few, and the delay too short (read in the code, not tried).
