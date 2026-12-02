/** The bits of the window that visibility needs; no Electron import, so tests can pass a fake. */
export interface VisibilityWindow {
  isVisible(): boolean
  /** Show without taking focus, and keep it on top. */
  show(): void
  hide(): void
}

export interface Visibility {
  /** Tray Show/Hide acts on what is on screen: an explicit Show also overrides fullscreen hiding. */
  trayToggle(): void
  fullscreen(on: boolean): void
  /** Tray "Reload" always brings the window back unless a fullscreen app is in front. */
  reload(): void
  /** Starting drift again shows a window the user hid, unless a fullscreen app is in front. */
  secondInstance(): void
  /** Bring the window in line with the flags (on ready-to-show). */
  apply(): void
}

export function createVisibility(win: VisibilityWindow): Visibility {
  // Why the window may be hidden: the user chose Hide in the tray, or a fullscreen app is in front.
  // Kept apart so leaving fullscreen never shows a window the user hid.
  let userHidden = false
  let fullscreenHidden = false

  const apply = (): void => {
    const shouldShow = !userHidden && !fullscreenHidden
    if (shouldShow && !win.isVisible()) win.show()
    else if (!shouldShow && win.isVisible()) win.hide()
  }

  const trayToggle = (): void => {
    if (win.isVisible()) {
      userHidden = true
    } else {
      userHidden = false
      fullscreenHidden = false
    }
    apply()
  }

  return {
    trayToggle,
    fullscreen(on) {
      fullscreenHidden = on
      apply()
    },
    reload() {
      userHidden = false
      apply()
    },
    // Clears only the user's reason, so a fullscreen app in front keeps the window hidden.
    secondInstance() {
      userHidden = false
      apply()
    },
    apply,
  }
}
