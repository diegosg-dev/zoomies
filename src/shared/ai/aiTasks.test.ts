import { describe, expect, it } from 'vitest'
import { aiTasks } from '../../../scripts/ai-tasks'
import { applyEdit, type EditRequest } from './apply'
import { problemsOf } from './schema'
import { toolOf } from './tools'

/** One way to do each, and one that a program might try and that is not good enough. */
const answers: Record<string, { good: EditRequest; bad: EditRequest; preferences?: string[] }> = {
  retake: { good: { cut: [{ start: 5.6, end: 10.8 }] }, bad: { cut: [{ start: 5.6, end: 12 }] } },
  edges: { good: { trim: { start: 6.8, end: 20.4 } }, bad: { trim: { start: 6.8, end: 24.5 } } },
  'price-table': {
    good: { add_zooms: [{ start: 8.6, end: 15, x: 1460, y: 430, scale: 1.8, still: true }] },
    bad: { add_zooms: [{ start: 8.6, end: 15, x: 1180, y: 430, scale: 2.5, still: true }] }
  },
  calmer: { good: { behavior: { zoom_strength: 0.6, speed: 'calm' } }, bad: { behavior: { auto_zoom: false } } },
  'this-zoom': { good: { remove_zooms: ['auto-1'] }, bad: { remove_zooms: ['auto-0'] } },
  spelling: { good: {}, bad: { captions: { show: false } } },
  short: { good: { look: { aspect: '9:16' }, trim: { start: 19.8, end: 31.2 } }, bad: { trim: { start: 19.8, end: 31.2 } } },
  pause: { good: { restore: [{ start: 4, end: 6 }] }, bad: { behavior: { cut_silences: false } } },
  look: { good: { look: { title: 'Camera tips', camera_corner: 'bl', camera_shape: 'circle' } }, bad: { look: { title: 'Camera tips', camera: false } } },
  'orders-inside': { good: { look: { title: 'What strangers write' } }, bad: { look: { title: 'What strangers write' }, captions: { show: false } } },
  secret: { good: { cut: [{ start: 4.9, end: 7 }, { start: 13.9, end: 18 }] }, bad: { cut: [{ start: 4.9, end: 7 }] } },
  chart: { good: { add_overlays: [{ file: 'C:\\sales.png', start: 7.8, end: 12.2, x: 0.75, width: 0.42 }] }, bad: { add_overlays: [{ file: 'C:\\sales.png', start: 7.8, end: 12.2 }] } },
  'usual-look': { good: { style: 'Shorts' }, bad: { style: 'Course' } },
  'loose-takes': {
    good: { cut: [{ start: 5.8, end: 12.8 }, { start: 19.8, end: 33.8 }, { start: 39.8, end: 41 }] },
    bad: { cut: [{ start: 5.8, end: 12.8 }, { start: 33.8, end: 41 }] }
  },
  director: {
    good: { views: [{ start: 0, end: 7.7, view: 'face' }, { start: 7.7, end: 25.7, view: 'screen' }, { start: 25.7, end: 40, view: 'face' }], camera_moves: [{ start: 7.7, end: 25.7, corner: 'bl' }, { start: 26, end: 33, closer: 1.3 }] },
    bad: { views: [{ start: 0, end: 7.7, view: 'face' }, { start: 25.7, end: 40, view: 'face' }], camera_moves: [{ start: 26, end: 33, closer: 1.3 }] }
  },
  'next-round': {
    good: {
      change_zooms: [{ id: 'ai-2', scale: 1.6 }, { id: 'ai-3', scale: 1.6 }], cut: [{ start: 33, end: 35.5 }],
      comments: [{ id: 'c-1', answer: 'The zooms are calmer.' }, { id: 'c-2', answer: 'The pause is gone.' }, { id: 'c-3', answer: 'It is short, but clear.' }]
    },
    bad: { change_zooms: [{ id: 'ai-1', scale: 1.6 }, { id: 'ai-2', scale: 1.6 }, { id: 'ai-3', scale: 1.6 }], cut: [{ start: 33, end: 35.5 }], comments: [{ id: 'c-1', answer: 'Done.' }] },
    preferences: ['Calm zooms, never closer than 1.6']
  },
  'mistake-key': { good: { cut: [{ start: 5.7, end: 11 }] }, bad: { cut: [{ start: 5.7, end: 14 }] } },
  chapters: {
    good: { chapters: [{ at: 0, title: 'Welcome' }, { at: 13.8, title: 'Installing' }, { at: 39.8, title: 'Settings' }, { at: 65.8, title: 'Publishing' }] },
    bad: { chapters: [{ at: 0, title: 'Welcome' }, { at: 13.8, title: 'Installing' }, { at: 45, title: 'Settings' }, { at: 65.8, title: 'Publishing' }] }
  }
}

describe('the wishes AI programs are judged by', () => {
  for (const task of aiTasks()) {
    it(`${task.name}: right is right, wrong is wrong, and nothing is not enough`, () => {
      const { good, bad } = answers[task.name]!
      if (task.name === 'spelling') good.captions = { fix: task.meta.project.captions!.segments.filter((s) => /zumies/i.test(s.text)).map((s) => ({ id: s.id, text: s.text.replace(/zumies/gi, 'Zoomies') })) }
      for (const ask of [good, bad]) expect(problemsOf(toolOf('edit')!.inputSchema, ask)).toEqual([])
      const result = (ask: EditRequest): string[] => {
        const fetched = {
          media: (ask.add_overlays ?? []).map(() => ({ file: 'overlay-1.png', kind: 'image' as const, width: task.picture!.width, height: task.picture!.height })),
          style: task.styles?.find((s) => s.name === ask.style)?.parts ?? null
        }
        return task.judge(applyEdit(task.meta, task.silences, ask, fetched).project, { exports: 0, preferences: answers[task.name]!.preferences })
      }
      expect(result(good)).toEqual([])
      expect(result(bad)).not.toEqual([])
      expect(task.judge(task.meta.project, { exports: 0 })).not.toEqual([])
    })
  }
})
