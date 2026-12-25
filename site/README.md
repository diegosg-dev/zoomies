# The Zoomies website

One page that shows what Zoomies does and sells it. It stands on its own: nothing outside
this folder is needed, so it can be brought to any branch.

| | |
|---|---|
| `npm install`, `npm run dev` | look at it while working on it |
| `npm run check` | types, tests and build |
| `npm run build` | the finished site in `dist/`: plain files, any web host will do |

## Start selling

Fill in `price` and `checkoutUrl` in [src/config.ts](src/config.ts) and build again. Every buy
button, the price tag and the text next to it change by themselves. With only one of the two,
or a link that is not https, the site keeps saying "not on sale yet".

Nothing on the page takes money, stores data, sets cookies or loads from another server.
The payment page belongs to the shop (Stripe, Paddle, Lemon Squeezy, ...).

## Put it on the VPS

With VPSAgent, as a new app from GitHub: repository `diegosg-dev/zoomies`, branch `website`,
Dockerfile path `site/Dockerfile`, port 8080. The path matters: left on "auto", VPSAgent finds the
desktop app in the top folder and builds that instead. The repository is private, so VPSAgent needs
a saved GitHub token that can read it.

## Before it goes public

- [ ] The name: step 5.1 of the roadmap (trademark, domain) is still open.
- [ ] The app's `package.json` says MIT, which lets any buyer pass the app on for free. Decide the licence.
- [ ] The app ships FFmpeg (GPL) and libuiohook (LGPL): their source has to be offered with it.
- [ ] Terms, refunds, privacy notice, and who the seller is. Not written, because they are legal choices.
- [ ] `og:image` in `index.html` has to become a full address (`https://.../share.png`).
- [ ] Every promise below is true for the version that is sold.

| The page says | Comes from | Still to prove |
|---|---|---|
| zooms on time, stays calm, follows, blur, sharp text | redesign 0.8.1 | on 20 varied recordings (roadmap 3.1) |
| cuts silences, pointer, background, MP4, 4 shapes | redesign 0.8.1 | long recording (2.2) |
| captions word by word, SRT, 190 MB download | redesign 0.8.1 | never tried with real speech (2.3) |
| webcam moves away, steering with Ctrl+Alt | redesign 0.8.1 | with a real camera and hand (2.1) |
| Windows 11 and recent Windows 10 | README of `main` | Windows 10 never tried (4.3) |
| "Install it" | roadmap 5.2 | there is only a zip so far |

## How it works

- `dive.ts` the big scroll: scenes drawn on one canvas, each in a hole of the one before (`zoom.ts`).
- `demo.ts` records mouse moves and clicks on the pretend PC (`desktop.ts`) and replays them.
- `engine/` is the app's camera and pointer smoothing, copied unchanged from `redesign-0.4`
  (a37fbbd). To refresh one: `git show <branch>:src/shared/planner/zoomPlanner.ts > src/engine/planner/zoomPlanner.ts`
- `art.ts` the lettering, the dog, the ball. No pictures are loaded.
- "Insane zoomies" is the app's zoom strength at 2.
- With "reduce motion" switched on, the page cuts between scenes and nothing plays by itself.

Font: Mona Sans, SIL Open Font License ([src/fonts/OFL.txt](src/fonts/OFL.txt)).
`public/share.png` is a screenshot of the first screen at 1200 x 630.
