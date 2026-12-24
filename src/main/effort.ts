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

/** What Zoomies asks of the computer while it records or is live, and gives back afterwards. */
export class Effort {
  private giveBack: (() => void) | null = null

  constructor(private readonly deps: Deps) {}

  /** Call it with every change; only differences do something. */
  set(working: boolean): void {
    if (working === (this.giveBack !== null)) return
    if (!working) {
      this.giveBack!()
      this.giveBack = null
      return
    }
    const { setPriority = osSetPriority, getPriority = osGetPriority } = this.deps
    const sleepAgain = this.deps.stayAwake()
    const before = new Map<number, number>()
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
    this.giveBack = () => {
      sleepAgain()
      for (const [pid, priority] of before) {
        try {
          setPriority(pid, priority)
        } catch {
          // ended in the meantime
        }
      }
    }
  }
}
