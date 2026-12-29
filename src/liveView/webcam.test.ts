import { describe, expect, it, vi } from 'vitest'
import { openLiveWebcam, pickWebcamDeviceId, webcamVideoConstraints, type ListedDevice, type WebcamMediaDevices } from './webcam'

function fakeStream(label: string) {
  const stop = vi.fn()
  const track = { label, stop }
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track]
  } as unknown as MediaStream
  return { stream, stop }
}

describe('liveView webcam helper', () => {
  it('uses the same resolution and frame rate constraints as the recorder', () => {
    expect(webcamVideoConstraints(null, false)).toEqual({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 }
    })
    expect(webcamVideoConstraints('cam-2', true)).toEqual({
      deviceId: { exact: 'cam-2' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 }
    })
  })

  it('matches by exact id first and falls back to label across session partitions', () => {
    const devices: ListedDevice[] = [
      { kind: 'audioinput', deviceId: 'mic-1', label: 'USB Mic' },
      { kind: 'videoinput', deviceId: 'salted-a', label: 'Integrated Camera' },
      { kind: 'videoinput', deviceId: 'salted-b', label: 'Sony ZV-E10' }
    ]
    expect(pickWebcamDeviceId(devices, { id: null })).toBeNull()
    expect(pickWebcamDeviceId(devices, { id: 'salted-b', label: 'Integrated Camera' })).toBe('salted-b')
    expect(pickWebcamDeviceId(devices, { id: 'default-session-hash', label: 'Sony ZV-E10' })).toBe('salted-b')
    expect(pickWebcamDeviceId(devices, { id: 'default-session-hash', label: 'Missing Cam' })).toBeNull()
  })

  it('opens the default camera directly when no specific device was chosen', async () => {
    const first = fakeStream('Integrated Camera')
    const media: WebcamMediaDevices = {
      enumerateDevices: vi.fn(async () => []),
      getUserMedia: vi.fn(async () => first.stream)
    }
    const got = await openLiveWebcam(media, { id: null }, false)
    expect(got).toBe(first.stream)
    expect(media.enumerateDevices).not.toHaveBeenCalled()
    expect(media.getUserMedia).toHaveBeenCalledWith({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }
    })
  })

  it('re-enumerates and switches to the chosen camera when labels unlock after initial grant', async () => {
    const wrong = fakeStream('Integrated Camera')
    const right = fakeStream('Sony ZV-E10')
    let calls = 0
    const media: WebcamMediaDevices = {
      enumerateDevices: vi.fn(async () =>
        calls++ === 0
          ? [{ kind: 'videoinput', deviceId: 'salted-a', label: '' }, { kind: 'videoinput', deviceId: 'salted-b', label: '' }]
          : [{ kind: 'videoinput', deviceId: 'salted-a', label: 'Integrated Camera' }, { kind: 'videoinput', deviceId: 'salted-b', label: 'Sony ZV-E10' }]
      ),
      getUserMedia: vi.fn(async (c: MediaStreamConstraints) => {
        const v = c.video as MediaTrackConstraints
        return (v.deviceId as { exact?: string } | undefined)?.exact === 'salted-b' ? right.stream : wrong.stream
      })
    }
    const got = await openLiveWebcam(media, { id: 'main-session-id', label: 'Sony ZV-E10' }, false)
    expect(got).toBe(right.stream)
    expect(wrong.stop).toHaveBeenCalledOnce()
    expect(media.getUserMedia).toHaveBeenCalledTimes(2)
  })
})
