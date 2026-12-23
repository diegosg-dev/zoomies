# PunchIn — progress log

Nightly job file: `/home/dev/.local/share/nightly/PUNCHIN.md` (with `COMMON.md`).
Repo: this folder. Local only — commits go to `main`, no remote, no push.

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
  see `TRY-ON-WINDOWS.md`. No renderer/export yet (milestone 2).
