import { describe, expect, it } from 'vitest'
import { BALL_SIZE } from '../src/shared/config'
import { computeLayout } from '../src/shared/layout'
import type { Point, Rect } from '../src/shared/layout'
import { createPointer } from '../src/main/pointer'

const wa: Rect = { x: 0, y: 0, width: 1920, height: 1040 }

/** A fake index.ts that records calls and keeps the ball like the real one. */
function setup() {
  const calls: string[] = []
  let ball: Point = { x: 500, y: 500 }
  let windowPos: Point | null = null
  const layout = computeLayout(ball, wa)
  const p = createPointer({
    setIgnore: (ignore) => calls.push(`ignore:${ignore}`),
    ball: () => ball,
    layout: () => layout,
    workAreaFor: () => wa,
    move: (b, w) => {
      ball = b
      windowPos = w
      calls.push('move')
    },
    relayout: () => calls.push('relayout'),
    scheduleSave: () => calls.push('save'),
  })
  return { p, calls, layout, ball: () => ball, windowPos: () => windowPos }
}

describe('pointer', () => {
  it('dragMove before dragStart does nothing', () => {
    const { p, calls, ball } = setup()
    p.dragMove(10, 10)
    expect(calls).toEqual([])
    expect(ball()).toEqual({ x: 500, y: 500 })
  })

  it('dragEnd without a drag does nothing', () => {
    const { p, calls } = setup()
    p.dragEnd()
    expect(calls).toEqual([])
  })

  it('drags from the start ball and keeps the ball offset inside the window', () => {
    const { p, ball, windowPos, layout } = setup()
    p.dragStart()
    p.dragMove(10, 10)
    p.dragMove(30, -20)
    expect(ball()).toEqual({ x: 530, y: 480 })
    expect(windowPos()).toEqual({ x: 530 - layout.ball.x, y: 480 - layout.ball.y })
  })

  it('clamps the dragged ball to the work area', () => {
    const { p, ball } = setup()
    p.dragStart()
    p.dragMove(-9000, 9000)
    expect(ball()).toEqual({ x: 0, y: 1040 - BALL_SIZE })
  })

  it('dragEnd relayouts and saves once', () => {
    const { p, calls } = setup()
    p.dragStart()
    p.dragMove(5, 5)
    p.dragEnd()
    p.dragEnd()
    expect(calls).toEqual(['move', 'relayout', 'save'])
  })

  it('reset during a drag keeps the spot, turns click-through on, and makes later moves and ends no-ops', () => {
    const { p, calls } = setup()
    p.dragStart()
    p.dragMove(5, 5)
    p.reset()
    p.dragMove(5, 5)
    p.dragEnd()
    expect(calls).toEqual(['move', 'relayout', 'save', 'ignore:true'])
  })

  it('reset with no drag only turns click-through on', () => {
    const { p, calls } = setup()
    p.reset()
    expect(calls).toEqual(['ignore:true'])
  })

  it('setIgnore passes through', () => {
    const { p, calls } = setup()
    p.setIgnore(false)
    p.setIgnore(true)
    expect(calls).toEqual(['ignore:false', 'ignore:true'])
  })
})
