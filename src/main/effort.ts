import { constants, getPriority as osGetPriority, setPriority as osSetPriority } from 'node:os'

const { PRIORITY_ABOVE_NORMAL } = constants.priority

type SetPriority = (pid: number, priority: number) => void

/**
 * Ahead of ordinary programs. Capturing takes little of the processor, but takes it
 * 60 times a second: on a busy computer, waiting for a turn shows as stutter.
 * Above normal is still below what Windows itself needs to stay responsive.
 */
export const firstInLine = (pid: number | undefined, setPriority: SetPriority = osSetPriority): void => {
  if (pid === undefined) return
  try {
    setPriority(pid, PRIORITY_ABOVE_NORMAL)
  } catch {
    // it has ended already, or the system does not allow it; it works without
  }
}

interface Deps {
  /** keeps screen and computer on until the returned function is called */
  stayAwake(): () => void
  /** Zoomies' own processes at this moment */
  processes(): number[]
  setPriority?: SetPriority
  getPriority?(pid: number): number
}

/** What Zoomies asks of the computer while it records, is live or plays a recording, and gives back afterwards. */
export class Effort {
  private giveBack: (() => void) | null = null
  /** what the processes had before, by process */
  private readonly before = new Map<number, number>()

  constructor(private readonly deps: Deps) {}

  /** Call it with every change, and when a window was opened: it may have brought a process of its own. */
  set(working: boolean): void {
    if (!working) {
      this.giveBack?.()
      this.giveBack = null
      return
    }
    const { setPriority = osSetPriority, getPriority = osGetPriority } = this.deps
    const { before } = this
    for (const pid of this.deps.processes()) {
      try {
        const now = getPriority(pid)
        if (now <= PRIORITY_ABOVE_NORMAL) continue // Chromium has its graphics process there already
        setPriority(pid, PRIORITY_ABOVE_NORMAL)
        before.set(pid, now)
      } catch {
        // it has just ended, or the system does not allow it; it works without
      }
    }
    if (this.giveBack) return
    const sleepAgain = this.deps.stayAwake()
    this.giveBack = () => {
      sleepAgain()
      for (const [pid, priority] of before) {
        try {
          setPriority(pid, priority)
        } catch {
          // ended in the meantime
        }
      }
      before.clear()
    }
  }
}
