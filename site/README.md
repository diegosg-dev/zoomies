# The Zoomies website

One page that shows what Zoomies does and sells it. It stands on its own: nothing outside
this folder is needed, so it can be brought to any branch.

| | |
|---|---|
| `npm install`, `npm run dev` | look at it while working on it (includes `/api/waitlist`) |
| `npm run check` | types, tests and build |
| `npm run build` | the finished static files in `dist/` |
| `npm run start` | serve `dist/` and `POST /api/waitlist` on port 8080 (`server.mjs`) |

## Waitlist & Start selling

While `price` or `checkoutUrl` in [src/config.ts](src/config.ts) is `null`, the pricing section shows a waitlist email form (`POST /api/waitlist`) instead of a buy button, noting the planned annual-license model without locking in a public price yet.

- **How signups are stored:** `server.mjs` (and Vite dev/preview middleware) handles `POST /api/waitlist`, validates and deduplicates emails, rate-limits bursts in memory, and appends `{ "email": "...", "createdAt": "..." }` lines to `WAITLIST_FILE` (default: `site/data/waitlist.ndjson` locally, `/data/waitlist.ndjson` inside Docker). No cookies, IPs, or tracking headers are saved.
- **Persistent storage on the VPS:** mount a persistent volume at `/data` in VPSAgent (or set `WAITLIST_FILE`) so waitlist signups survive container rebuilds.
- **Purely static hosts:** `npm run build` still outputs standalone static files in `dist/`, though `POST /api/waitlist` requires `server.mjs` (or a host proxy/function at `/api/waitlist`).

To open sales, fill in `price` and `checkoutUrl` in [src/config.ts](src/config.ts) and build again. Every buy button, the price tag and the text next to it change automatically, and the waitlist form hides itself. With only one of the two, or a link that is not `https:`, the site stays in waitlist mode.

Nothing on the page takes money, sets cookies or loads from another server. The payment page belongs to the shop (Stripe, Paddle, Lemon Squeezy, ...).

## Put it on the VPS

With VPSAgent, as a new app from GitHub: repository `diegosg-dev/zoomies`, branch `website`,
Dockerfile path `site/Dockerfile`, port 8080. The container runs the unprivileged Node 24 server
(`server.mjs`) serving `dist/` (with byte-range support for MP4 video) and `POST /api/waitlist`.
Mount a volume at `/data` so `/data/waitlist.ndjson` persists across deploys. The Dockerfile path
matters: left on "auto", VPSAgent finds the desktop app in the top folder and builds that instead.
The repository is private, so VPSAgent needs a saved GitHub token that can read it.

## Before it goes public

- [ ] The name: step 5.1 of the roadmap (trademark, domain) is still open.
- [ ] The app's `package.json` says MIT, which lets any buyer pass the app on for free. Decide the licence.
- [ ] The app ships FFmpeg (GPL) and libuiohook (LGPL): their source has to be offered with it.
- [ ] Terms, refunds, privacy notice, and who the seller is. Not written, because they are legal choices.
- [ ] `og:image` in `index.html` has to become a full address (`https://.../share.png`).
- [ ] Every promise below is true for the version that is sold.

| The page says | Comes from | Still to prove |
|---|---|---|
| zooms on time, stays calm, follows, blur, sharp text | 0.8.0 | on 20 varied recordings (roadmap 3.1) |
| cuts silences, pointer, background, MP4, 4 shapes | 0.8.1 | long recording (2.2) |
| captions word by word, SRT, 190 MB download | 0.8.1 | never tried with real speech (2.3) |
| webcam moves away, steering with Ctrl+Alt | 0.8.0 | with a real camera and hand (2.1) |
| face, both, screen; changes by itself | 0.11.0 | a real five minutes (3b.1) |
| sentences said twice are cut, once there are captions | 0.14.0 | with Diego's own voice, on Windows (3b.2) |
| pictures and videos on top, chapters | 0.14.0 | on Windows (3b.5) |
| Go live for OBS, one second late, with the face | 0.10.0, 0.12.0 | in OBS itself (1.2, 3b.1b) |
| Record while live, edit it afterwards | 0.12.0 | one real stream (3b.1b) |
| AI programs read, look, edit, undo, caption, export | 0.13.0 | one real video with Claude Code (3c.1b) |
| AI cannot record, delete, or export while recording or live | 0.13.0, `agent/service.ts` | |
| Windows 11 and recent Windows 10 | README of `main` | Windows 10 never tried (4.3) |
| "Install it" | 0.9.0 | not signed: Windows warns (5.3) |

Not on the page on purpose: zooms that show the whole window that was clicked (0.14.0). Never tried on Windows (3.2).

## Words

One word for one thing, because testers got lost: **zoom** is what moves the picture, **webcam** is your face (never "camera" for
either), **recording** is the original, **video** is what comes out, **pretend PC** is what the demos play on. OBS, Claude Code and MCP are
explained where they first matter. The page goes: what it does by itself, change it afterwards, steer it meanwhile.

## How it works

- `dive.ts` the big scroll: scenes drawn on one canvas, each in a hole of the one before (`zoom.ts`).
- `demo.ts` records mouse moves and clicks on the pretend PC (`desktop.ts`) and replays them.
- `edit.ts` is the section about changing the video; `changes.ts` has its recording, the edits and the example
  conversations. The conversations are written for the page, no AI runs there. Their `args` are what the app's `edit` tool takes.
- `live.ts` is the section about steering and OBS; `onair.ts` connects the app's steering, delay and face views.
  Until somebody touches it, it plays `CUES`.
- `film.ts` draws one picture of a finished video, for all three demos.
- `engine/` is the app's own code, copied unchanged from `main` (0.14.0, af5eef4), with the same folders as `src/shared/`. Only `ipc.ts`,
  `planner/viewPlanner.ts` and `render/scene.ts` are cut down to what the others need.
  To refresh one: `git show main:src/shared/planner/zoomPlanner.ts > src/engine/planner/zoomPlanner.ts`
- `art.ts` the lettering, the dog, the ball. No pictures are loaded.
- "Insane zoomies" is the app's zoom strength at 2.
- With "reduce motion" switched on, the page cuts between scenes and nothing plays by itself.

Font: Mona Sans, SIL Open Font License ([src/fonts/OFL.txt](src/fonts/OFL.txt)).
`public/share.png` is a screenshot of the first screen at 1200 x 630.
