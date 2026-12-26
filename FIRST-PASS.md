# What the first pass should do by itself

Diego recorded 7.5 minutes on 2026-12-26 with mistakes in it on purpose, had an AI program (Claude, through Zoomies' own
tools) edit it, and liked the result "a lot". This says what was changed by hand, and which rules would have
made Zoomies do it alone. The steps are in `ROADMAP.md`, part 3a.

Recording: `rec-2026-12-26T13-42-50-364Z` (a website and an app in a full-screen browser, voice, webcam).
**One recording.** Every number below is a starting point to try on others, not a finding.

## What was changed

| | Zoomies alone | After the AI edit |
|---|---|---|
| Finished length | 413 s | 360 s |
| Spoken mistakes cut | 1 | that one, and the other false starts, lost sentences and long "uh"s |
| Zooms | 22 planned from clicks, nearly all 2x at the click | 17, none of them at a click: 1.35x to 1.9x on a whole section |
| Camera while zoomed | follows the pointer | stands still |
| Captions | still showed words that were cut | about 21 lines corrected |
| Artemis animation, 401-410 s | cut away as silence | brought back |
| Chapters | none | 9 |

### The zooms

| Recording time | What is framed | Scale |
|---|---|---|
| 18-32 | headline of the page | 1.35 |
| 55-61, 61-71 | message box with model menu, then the second opinion | 1.7, 1.6 |
| 91-100 | list of models | 1.35 |
| 124-139, 152-159 | "Auto pick" section, then only its examples | 1.35, 1.9 |
| 178-188, 188-198 | three answers side by side, then the synthesis | 1.35, 1.7 |
| 206-211 | chart with question, sliders and its text | 1.35 |
| 220-233, 246-266 | files card, document with tracked changes | 1.6, 1.8 |
| 269-282, 296-304 | six features, three prices | 1.35 |
| 329-345, 350-361, 370-389 | message box, reply, model menu | 1.7 |
| 394-416 | Artemis diagram | 1.4 |

The first try at these had four faults, found only by looking at the finished pictures: the small camera covered text (twice),
one of three prices was cut off, and one zoom outlasted the scroll to the next section.

## The rules

**Where**
1. Frame the thing that is talked about, whole: card, menu, table, section. A click says *when* something matters, seldom *where*:
   the thing it opens is usually somewhere else.
2. Never cut through text or a box. If the neighbours would be cut, go wider until they are in or out.
3. Leave the browser's bars and the taskbar out. They distract, and the bookmarks here showed parts of e-mail addresses.

**How close**
4. The size of the thing decides: about 90% of the picture. A section as wide as the page gets about 1.35x, a card 1.6-1.7x, a
   small list up to 1.9x. Never 2x by default.
5. If it does not fit at 1.25x or more, do not zoom.

**When**
6. Begin as the sentence about it begins, end as that sentence ends or when the page scrolls or changes, whichever is first.
7. Hold. Here zooms lasted 6 to 22 s, 12 on average. The camera does not follow the pointer inside a frame.
8. Two things on one page, one after the other: go straight across. Otherwise rest on the whole screen in between.
9. No zoom while scrolling, for navigation clicks (tabs, menus of the site) or during a cut.

**Mistakes and pauses**
10. Cut a dropped sentence also when it is started again in other words ("which is the best, um, way. Sorry. And we also...").
    "Sorry" and long "uh"s point to one.
11. A silence in which the screen moves by itself (an animation, an answer being written) is not a pause.
12. Captions never show a word that is cut.

**Check yourself**
13. Look at the middle and both ends of every zoom in the finished picture: is text cut at the edge, does the small camera or a
    caption cover text, has the page scrolled away? Then go wider, move, or shorten.

## How Zoomies can know this

- **What is on the screen:** the recording knows clicks, windows and, only in classic programs, controls. In a browser everything is one
  control of 1910x933, so rules 1-5 need the picture. First try: find boxes and blocks of text in a still frame (edges and empty
  bands between them), on this computer. Windows' accessibility tree may know the parts of a web page too; not tried.
- **When:** sentences are there once captions are made, scrolls and changes of the picture are recorded (`busy`, `shown`). In this recording no
  scroll event was saved although the page was scrolled often, so scrolling has to be seen in the picture, or that fixed.
- **Live** cannot know the sentence or what comes next. It can use 2-5, 7 and 9, and already does part of it since 0.15.3.
- **An AI program** stays the best judge of what is talked about. The first pass should only need it for the last bit.

`npm run judge:live` compares a camera with a finished edit. The same measure for the recorded zooms, against this edit, says whether
a change to the rules helps. Today, live against this edit: in or out agrees 68% of the time; when both are zoomed, 47% the same picture.

## Faults found on the way

- **The face is late against the voice**, about 0.24 s in this recording. Voice, pointer and screen agree (clicks are heard within about
  15 ms of where they were recorded, and an export keeps the sound within 30 ms), so it is the camera alone. Measured by comparing the
  movement of the jaw with the loudness of the voice: clearest at 533 ms into the camera's file, where `webcamOffsetSec` says 295 ms.
  Likely cause, not proven: `beginCamera` (`src/engine/tracks.ts`) takes the moment the recorder starts for the moment the first picture was
  taken, but the camera hands pictures over late, more so in the dark (it ran at 15 per second here). There is no setting to correct it either.
- **The small camera picks its corner by chance** when a zoom is centred: all four are equally far from the middle (`planWebcamBubble`), so rounding
  decides, and preview and export can differ. A tie should go to the home corner, or better, to the corner that covers no text.
