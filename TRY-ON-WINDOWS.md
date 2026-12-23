# Try on Windows

**Recording on Windows has never been tried.** The app records, plays back and
exports real screens on the Linux development machine. The Windows part
(FFmpeg's `gfxcapture`, window positions through `user32.dll`) is written and
its command lines are tested, but no Windows computer was available. This list
is what to check, most important first.

Unpack `PunchIn-0.3.0-win.zip`, start `PunchIn.exe`. Windows may warn about an
unknown publisher, because the app is not signed: "More info", "Run anyway".

## 1. The first recording (5 minutes)

1. The start screen shows a picture of each screen and window. Pick the screen,
   leave microphone on, press the red button, and after 3-2-1 click a few
   things, type somewhere, talk, stay silent for a few seconds.
   *Expected:* PunchIn gets out of the way by itself.
2. Press Ctrl+Shift+X.
   *Expected:* the finished result opens after a few seconds: it zooms in where
   you clicked, silences are gone, the pointer is big and smooth.
3. Look for these mistakes, which are the likely ones:
   - **two pointers** (a small one and the big one): the capture did not leave
     the real pointer out
   - the zoom goes to the **wrong place**: screen scaling (125 %, 150 %) is
     converted wrongly
   - zooms, clicks or voice come **too early or too late**
   - PunchIn itself is visible in the recording
   - a yellow frame around the screen while recording is normal on Windows 10
4. Press **Export MP4**, then **Show file**.
   *Expected:* the video in `Videos\PunchIn` looks like the preview. Note how
   long a one-minute recording takes to export.

If recording does not start, the red message says why; please copy it.

## 2. Other things to record

- One window instead of the screen; move and resize it while recording.
  Close it while recording: the recording should end by itself and be usable.
- A second monitor, best with a different scaling than the first.
- Computer sound (play a video) together with the microphone.
- Webcam: a small picture in the corner that gets out of the way of zooms.
  Lips and voice should match.
- A game or a video in full screen, at 60 frames per second.

## 3. Review and export

- Vertical (Shorts), cut silences on/off, switch off or change a zoom, another
  background. The export must match the preview every time.
- **Captions**: the first time it downloads a speech model (190 MB) after you
  press the button; later it works offline. *This has only been tested with a
  stand-in for the speech program, never with real speech.* If it says that the
  "Visual C++ Redistributable" is needed, install it from the link shown.
- Cancel an export: nothing is left in the Videos folder.

## 4. When things go wrong

- End PunchIn in the Task Manager while recording, start it again.
  *Expected:* the recording is offered under "Recover", and works.
- Check in the Task Manager that no `ffmpeg.exe` keeps running after that.
- Unplug the microphone and record: there should be a clear message.
