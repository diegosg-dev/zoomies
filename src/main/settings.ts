import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { sanitizeMotion } from '../shared/recording/project'
import type { Rect } from '../shared/recording/types'
import { LANGUAGES } from '../shared/captions/languages'
import { sanitizeStyles } from '../shared/recording/styles'
import { normalizeUpdateSource } from '../shared/update'
import { ASSISTANTS } from '../shared/ai/assistant'
import { preferencesFrom, sanitizePreferences } from '../shared/ai/preferences'
import { COUNTDOWNS, DEFAULT_PRESENTER, type AppSettings } from '../shared/ipc'

const partFrom = (raw: unknown): Rect | null => {
  const { x, y, w, h } = (raw ?? {}) as Record<string, unknown>
  const inside = [x, y, w, h].every((v) => typeof v === 'number' && v >= 0 && v <= 1)
  return inside && (w as number) > 0 && (h as number) > 0 ? { x, y, w, h } as Rect : null
}

/** Accept only what has the right type; everything else keeps its value. */
export function mergeSettings(base: AppSettings, raw: unknown): AppSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const flag = (k: 'mic' | 'systemAudio' | 'webcam' | 'autoZoom' | 'autoViews' | 'liveView' | 'editNew' | 'autoUpdate'): boolean => (typeof r[k] === 'boolean' ? r[k] : base[k])
  const id = (k: 'micId' | 'webcamId' | 'sourceId'): string | null =>
    r[k] === null || (typeof r[k] === 'string' && r[k].length < 1000) ? (r[k] as string | null) : base[k]
  const styles = r.styles === undefined ? base.styles : sanitizeStyles(r.styles)
  const usual = r.usualStyle === null || typeof r.usualStyle === 'string' ? r.usualStyle : base.usualStyle
  const updateSource = r.updateSource === undefined
    ? base.updateSource
    : r.updateSource === null || (typeof r.updateSource === 'string' && r.updateSource.trim() === '')
      ? null
      : typeof r.updateSource === 'string' && r.updateSource.length < 1000
        ? (normalizeUpdateSource(r.updateSource) ?? base.updateSource)
        : base.updateSource
  const presenter = base.presenter ?? DEFAULT_PRESENTER
  const p = r.presenter && typeof r.presenter === 'object' ? r.presenter as Record<string, unknown> : null
  return {
    presenter: p ? {
      size: typeof p.size === 'number' && Number.isInteger(p.size) && p.size >= 16 && p.size <= 32 ? p.size : presenter.size,
      swap: typeof p.swap === 'boolean' ? p.swap : presenter.swap,
      materials: typeof p.materials === 'boolean' ? p.materials : presenter.materials,
      mirror: typeof p.mirror === 'boolean' ? p.mirror : presenter.mirror
    } : base.presenter,
    preferences: r.preferences !== undefined ? sanitizePreferences(r.preferences)
      : typeof r.always === 'string' && base.preferences.length === 0 ? preferencesFrom(r.always) // as it was called until 0.18.0
        : base.preferences,
    language: r.language === null ? null : (LANGUAGES.find((l) => l.id === r.language)?.id ?? base.language),
    editNew: flag('editNew'),
    assistant: r.assistant === null ? null : (ASSISTANTS.find((a) => a === r.assistant) ?? base.assistant ?? null),
    countdown: COUNTDOWNS.find((c) => c === r.countdown) ?? base.countdown,
    exportsFolder: typeof r.exportsFolder === 'string' && isAbsolute(r.exportsFolder) ? r.exportsFolder : base.exportsFolder,
    autoZoom: flag('autoZoom'),
    autoViews: flag('autoViews'),
    motion: r.motion === undefined ? base.motion : sanitizeMotion(r.motion),
    styles,
    usualStyle: usual !== null && styles.some((s) => s.name === usual) ? usual : null,
    liveView: flag('liveView'),
    mic: flag('mic'),
    systemAudio: flag('systemAudio'),
    webcam: flag('webcam'),
    micId: id('micId'),
    webcamId: id('webcamId'),
    sourceId: id('sourceId'),
    ...(r.part === undefined ? (base.part ? { part: base.part } : {}) : { part: partFrom(r.part) }),
    updateSource,
    autoUpdate: flag('autoUpdate')
  }
}

/** Settings in one small file. A damaged file means default settings, never a broken app. */
export class SettingsStore {
  private value: AppSettings

  constructor(private readonly path: string, defaults: AppSettings) {
    let raw: unknown = null
    try {
      raw = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      // first start
    }
    this.value = mergeSettings(defaults, raw)
  }

  get(): AppSettings {
    return this.value
  }

  save(change: unknown): AppSettings {
    this.value = mergeSettings(this.value, change)
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.value, null, 2) + '\n', 'utf8')
    renameSync(`${this.path}.tmp`, this.path)
    return this.value
  }
}
