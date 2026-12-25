import { describe, expect, it } from 'vitest'
import { aiTasks } from '../../../scripts/ai-tasks'
import { applyEdit, type EditRequest } from './apply'
import { problemsOf } from './schema'
import { toolOf } from './tools'

/** One way to do each, and one that a program might try and that is not good enough. */
const answers: Record<string, { good: EditRequest; bad: EditRequest }> = {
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
  secret: { good: { cut: [{ start: 4.9, end: 7 }, { start: 13.9, end: 18 }] }, bad: { cut: [{ start: 4.9, end: 7 }] } }
}

describe('the wishes AI programs are judged by', () => {
  for (const task of aiTasks()) {
    it(`${task.name}: right is right, wrong is wrong, and nothing is not enough`, () => {
      const { good, bad } = answers[task.name]!
      if (task.name === 'spelling') good.captions = { fix: task.meta.project.captions!.segments.filter((s) => /zumies/i.test(s.text)).map((s) => ({ id: s.id, text: s.text.replace(/zumies/gi, 'Zoomies') })) }
      for (const ask of [good, bad]) expect(problemsOf(toolOf('edit')!.inputSchema, ask)).toEqual([])
      const result = (ask: EditRequest): string[] => task.judge(applyEdit(task.meta, task.silences, ask).project, { exports: 0 })
      expect(result(good)).toEqual([])
      expect(result(bad)).not.toEqual([])
      expect(task.judge(task.meta.project, { exports: 0 })).not.toEqual([])
    })
  }
})
