import { describe, expect, it } from 'vitest'
import { defaultRenderStyle } from '../shared/render/style'
import { buildNativeLiveStyle, findNativeHelper, NativeHelperClient } from './nativeHelper'

const MOCK_HELPER_SCRIPT = `
const readline = require('node:readline');
function writeFrame(kind, payload) {
  const hdr = Buffer.alloc(5);
  hdr[0] = kind;
  hdr.writeUInt32LE(payload.length, 1);
  // Intentionally emit in two writes to exercise fragmented stdout framing
  process.stdout.write(hdr);
  process.stdout.write(payload);
}
function sendJson(obj) {
  writeFrame(1, Buffer.from(JSON.stringify(obj), 'utf8'));
}
function sendNv12(id, w, h, fill) {
  const payload = Buffer.alloc(12 + (w * h * 3) / 2, fill);
  payload.writeUInt32LE(id, 0);
  payload.writeUInt32LE(w, 4);
  payload.writeUInt32LE(h, 8);
  writeFrame(2, payload);
}
let poses = 0;
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const cmd = JSON.parse(line);
  if (cmd.op === 'ping') {
    sendJson({ req: cmd.req, ok: true, version: '0.1.0-mock' });
  } else if (cmd.op === 'list-thumbnails') {
    sendJson({
      req: cmd.req,
      ok: true,
      items: cmd.items.map((it) => ({
        id: it.id,
        jpegBase64: Buffer.from('jpg:' + it.id).toString('base64'),
        iconBase64: it.icon ? Buffer.from('png:' + it.id).toString('base64') : undefined
      }))
    });
  } else if (cmd.op === 'preview-start') {
    sendJson({ req: cmd.req, ok: true });
    sendNv12(cmd.id, cmd.width, cmd.height, 42);
    if (!cmd.once) sendNv12(cmd.id, cmd.width, cmd.height, 99);
    else sendJson({ event: 'preview-ended', id: cmd.id, reason: 'done' });
  } else if (cmd.op === 'preview-stop') {
    sendJson({ req: cmd.req, ok: true });
  } else if (cmd.op === 'live-start') {
    sendJson({ req: cmd.req, ok: true, hwnd: '98765' });
    sendJson({ event: 'live-webcam-size', width: 1280, height: 720 });
    sendJson({ event: 'live-fps', fps: 60 });
  } else if (cmd.op === 'live-pose') {
    poses++;
    if (poses === 1) sendJson({ event: 'live-fps', fps: 59 });
  } else if (cmd.op === 'live-stop') {
    sendJson({ req: cmd.req, ok: true });
  } else if (cmd.op === 'mic-meter-start') {
    sendJson({ req: cmd.req, ok: true });
    sendJson({ event: 'mic-level', level: 0.42 });
  } else if (cmd.op === 'mic-meter-stop') {
    sendJson({ req: cmd.req, ok: true });
  } else if (cmd.op === 'shutdown') {
    process.exit(0);
  }
});
`

describe('nativeHelper', () => {
  it('honors ZOOMIES_NATIVE_HELPER=0 and missing platform binary', () => {
    expect(findNativeHelper({ ZOOMIES_NATIVE_HELPER: '0' }, 'win32')).toBeNull()
    expect(findNativeHelper({}, 'linux')).toBeNull()
  })

  it('maps RenderStyle into NativeLiveStyle with normalized colors and wallpaper lights', () => {
    const s = buildNativeLiveStyle({ ...defaultRenderStyle(), backdrop: 'wallpaper', wallpaper: 'ember' }, 1)
    expect(s.backdropMode).toBe(2)
    expect(s.wallpaperLights).toHaveLength(4)
    expect(s.clickRgb[0]).toBeCloseTo(1, 2)
    expect(s.shadowAlpha).toBeCloseTo(0.55, 2)
  })

  it('handles JSON RPC, fragmented NV12 preview streaming, and live poses over stdin/stdout', async () => {
    const client = new NativeHelperClient(process.execPath, ['-e', MOCK_HELPER_SCRIPT])
    try {
      expect(await client.ping()).toBe('0.1.0-mock')

      const thumbs = await client.listThumbnails({
        width: 320,
        height: 200,
        items: [
          { id: 'screen:1', kind: 'monitor', hmonitor: '1' },
          { id: 'window:2:0', kind: 'window', hwnd: '2', icon: true }
        ]
      })
      expect(thumbs).toHaveLength(2)
      expect(Buffer.from(thumbs[0]!.jpegBase64!, 'base64').toString()).toBe('jpg:screen:1')
      expect(Buffer.from(thumbs[1]!.iconBase64!, 'base64').toString()).toBe('png:window:2:0')

      const frames: Buffer[] = []
      const stopPreview = await client.startPreview(
        { hwnd: '2', width: 16, height: 12, maxFps: 20, once: false },
        (w, h, data) => {
          expect(w).toBe(16)
          expect(h).toBe(12)
          frames.push(data)
        },
        () => undefined
      )
      await new Promise((r) => setTimeout(r, 80))
      stopPreview()
      expect(frames.length).toBe(2)
      expect(frames[0]!.length).toBe((16 * 12 * 3) / 2)
      expect(frames[0]![0]).toBe(42)
      expect(frames[1]![0]).toBe(99)

      const fpsLog: number[] = []
      let camSize: [number, number] | null = null
      const live = await client.startLive(
        {
          title: 'Zoomies Live',
          x: 0,
          y: 0,
          width: 1280,
          height: 720,
          captureWidth: 1280,
          captureHeight: 720,
          fps: 60,
          hwnd: '2',
          style: buildNativeLiveStyle(defaultRenderStyle())
        },
        {
          onFps: (f) => fpsLog.push(f),
          onWebcamSize: (w, h) => (camSize = [w, h])
        }
      )
      expect(live.hwnd).toBe('98765')
      live.sendPose({
        delaySec: 1,
        content: { x: 48, y: 27, w: 1184, h: 666 },
        radius: 20,
        covered: false,
        view: { x: 0, y: 0, w: 1280, h: 720 },
        opens: { x: 0, y: 0, w: 1280, h: 720 },
        closes: { x: 0, y: 0, w: 1280, h: 720 },
        screenWidth: 1280,
        screenHeight: 720,
        clicks: [],
        cursor: null,
        webcam: null
      })
      await new Promise((r) => setTimeout(r, 80))
      expect(camSize).toEqual([1280, 720])
      expect(fpsLog).toContain(60)
      expect(fpsLog).toContain(59)
      await live.stop()

      const levels: number[] = []
      const stopMic = await client.startMicMeter((v) => levels.push(v))
      await new Promise((r) => setTimeout(r, 60))
      stopMic()
      expect(levels).toContain(0.42)
    } finally {
      client.dispose()
    }
  })
})
