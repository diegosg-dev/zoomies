import type { LiveWebcam } from '../shared/ipc'

export interface ListedDevice {
  kind: string
  deviceId: string
  label: string
}

export interface WebcamMediaDevices {
  enumerateDevices(): Promise<ListedDevice[]>
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>
}

export const isLowSpec = (): boolean =>
  (navigator.hardwareConcurrency || 4) <= 4 || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4

/**
 * Matches the recorder's exact camera constraints (`src/engine/tracks.ts`) so
 * Chromium shares the already-open physical camera cleanly during recording.
 */
export function webcamVideoConstraints(deviceId: string | null, lowSpec = isLowSpec()): MediaTrackConstraints {
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    width: { ideal: lowSpec ? 1280 : 1920 },
    height: { ideal: lowSpec ? 720 : 1080 },
    frameRate: { ideal: 30 }
  }
}

/**
 * Resolve the chosen webcam inside the live view's own session partition.
 * Chromium salts `deviceId` per session partition, so when the main window's id
 * is not present here we match the same physical camera by its label.
 */
export function pickWebcamDeviceId(devices: readonly ListedDevice[], wanted: Pick<LiveWebcam, 'id' | 'label'>): string | null {
  if (!wanted.id && !wanted.label) return null
  const cams = devices.filter((d) => d.kind === 'videoinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId))
  if (wanted.id) {
    const exact = cams.find((d) => d.deviceId === wanted.id)
    if (exact) return exact.deviceId
  }
  if (wanted.label) {
    const byLabel = cams.find((d) => d.label === wanted.label)
    if (byLabel) return byLabel.deviceId
  }
  return null
}

const isMissingDevice = (err: unknown): boolean =>
  err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError')

/** Open the webcam for the live view without racing or fighting the recorder. */
export async function openLiveWebcam(
  mediaDevices: WebcamMediaDevices,
  wanted: Pick<LiveWebcam, 'id' | 'label'>,
  lowSpec = isLowSpec()
): Promise<MediaStream> {
  const open = (id: string | null): Promise<MediaStream> =>
    mediaDevices.getUserMedia({ video: webcamVideoConstraints(id, lowSpec) })

  if (!wanted.id && !wanted.label) return open(null)

  const devices = await mediaDevices.enumerateDevices().catch(() => [] as ListedDevice[])
  const picked = pickWebcamDeviceId(devices, wanted)
  if (picked) {
    try {
      return await open(picked)
    } catch (err) {
      if (!isMissingDevice(err)) throw err
      return open(null)
    }
  }

  // Labels may be blank before the first grant in this session partition; open once, then switch if needed.
  const hadLabels = devices.some((d) => d.kind === 'videoinput' && d.label.length > 0)
  const fallback = await open(null)
  if (!wanted.label || hadLabels) return fallback
  const currentLabel = fallback.getVideoTracks()[0]?.label ?? ''
  if (currentLabel === wanted.label) return fallback

  const unlocked = await mediaDevices.enumerateDevices().catch(() => [] as ListedDevice[])
  const matched = pickWebcamDeviceId(unlocked, wanted)
  if (!matched) return fallback

  fallback.getTracks().forEach((t) => t.stop())
  try {
    return await open(matched)
  } catch (err) {
    if (!isMissingDevice(err)) throw err
    return open(null)
  }
}
