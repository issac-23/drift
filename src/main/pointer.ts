import { dragBall, dragWindow } from '../shared/layout'
import type { Layout, Point, Rect } from '../shared/layout'

/** What the pointer module needs from index.ts; no Electron import, so tests can pass a fake. */
export interface PointerAdapter {
  /** true: click-through, forwarding mouse moves so the renderer can still hit-test. */
  setIgnore(ignore: boolean): void
  ball(): Point
  layout(): Layout | null
  workAreaFor(p: Point): Rect
  /** Set the ball and place the window at `win` (screen coordinates). */
  move(ball: Point, win: Point): void
  relayout(): void
  scheduleSave(): void
}

export interface Pointer {
  setIgnore(ignore: boolean): void
  dragStart(): void
  dragMove(dx: number, dy: number): void
  dragEnd(): void
  /** A fresh page has no zone and no drag: make the window click-through and drop any drag. */
  reset(): void
}

export function createPointer(a: PointerAdapter): Pointer {
  let startBall: Point | null = null

  return {
    setIgnore: (ignore) => a.setIgnore(ignore),
    dragStart() {
      startBall = { ...a.ball() }
    },
    dragMove(dx, dy) {
      const layout = a.layout()
      if (!startBall || !layout) return
      const ball = dragBall(startBall, dx, dy, a.workAreaFor)
      // Which side the panel opens on is recomputed on release, not mid-drag.
      a.move(ball, dragWindow(ball, layout))
    },
    dragEnd() {
      if (!startBall) return
      startBall = null
      a.relayout()
      a.scheduleSave()
    },
    reset() {
      // A drag cut short by a crash or reload still keeps where it got to.
      if (startBall) {
        startBall = null
        a.relayout()
        a.scheduleSave()
      }
      a.setIgnore(true)
    },
  }
}
