import { describe, expect, it } from 'vitest'
import { createVisibility } from '../src/main/visibility'

/** A fake window that records calls; it starts hidden, like the real one (show: false). */
function setup() {
  const calls: string[] = []
  let visible = false
  const win = {
    isVisible: () => visible,
    show: () => {
      visible = true
      calls.push('show')
    },
    hide: () => {
      visible = false
      calls.push('hide')
    },
  }
  const v = createVisibility(win)
  return { v, calls, visible: () => visible }
}

describe('visibility', () => {
  it('shows on ready-to-show and only acts when the state differs', () => {
    const { v, calls, visible } = setup()
    v.apply()
    v.apply()
    expect(visible()).toBe(true)
    expect(calls).toEqual(['show'])
  })

  it('tray toggle hides a visible window and shows a hidden one', () => {
    const { v, visible } = setup()
    v.apply()
    v.trayToggle()
    expect(visible()).toBe(false)
    v.trayToggle()
    expect(visible()).toBe(true)
  })

  it('hides for fullscreen and shows again when it ends', () => {
    const { v, visible } = setup()
    v.apply()
    v.fullscreen(true)
    expect(visible()).toBe(false)
    v.fullscreen(false)
    expect(visible()).toBe(true)
  })

  it('fullscreen ending does not show a user-hidden window', () => {
    const { v, visible } = setup()
    v.apply()
    v.trayToggle()
    v.fullscreen(true)
    v.fullscreen(false)
    expect(visible()).toBe(false)
  })

  it('an explicit Show during fullscreen stays shown until fullscreen next changes', () => {
    const { v, visible } = setup()
    v.apply()
    v.fullscreen(true)
    v.trayToggle()
    expect(visible()).toBe(true)
    v.apply()
    v.reload()
    v.secondInstance()
    expect(visible()).toBe(true)
    v.fullscreen(true)
    expect(visible()).toBe(false)
  })

  it('Show during fullscreen also clears the fullscreen reason when it ends', () => {
    const { v, visible } = setup()
    v.apply()
    v.fullscreen(true)
    v.trayToggle()
    v.fullscreen(false)
    expect(visible()).toBe(true)
  })

  it('reload clears user hiding and shows', () => {
    const { v, visible } = setup()
    v.apply()
    v.trayToggle()
    v.reload()
    expect(visible()).toBe(true)
  })

  it('reload does not override fullscreen hiding', () => {
    const { v, visible } = setup()
    v.apply()
    v.fullscreen(true)
    v.reload()
    expect(visible()).toBe(false)
  })

  it('second instance shows only a user-hidden window', () => {
    const { v, visible } = setup()
    v.apply()
    v.secondInstance()
    expect(visible()).toBe(true)
    v.trayToggle()
    v.secondInstance()
    expect(visible()).toBe(true)
  })

  it('second instance leaves a fullscreen-hidden window hidden', () => {
    const { v, visible } = setup()
    v.apply()
    v.fullscreen(true)
    v.secondInstance()
    expect(visible()).toBe(false)
  })

  it('second instance during fullscreen clears user hiding but stays hidden until fullscreen ends', () => {
    const { v, visible } = setup()
    v.apply()
    v.trayToggle()
    v.fullscreen(true)
    v.secondInstance()
    expect(visible()).toBe(false)
    v.fullscreen(false)
    expect(visible()).toBe(true)
  })

  it('only ever calls show or hide on the window (the no-focus rule is showInactive in index.ts, covered by e2e)', () => {
    const { v, calls } = setup()
    v.apply()
    v.trayToggle()
    v.fullscreen(true)
    v.reload()
    v.secondInstance()
    expect(calls.every((c) => c === 'show' || c === 'hide')).toBe(true)
  })
})
