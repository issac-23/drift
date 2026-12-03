import { useCallback, useEffect, useRef, useState } from 'react'
import { CLOSE_DELAY_MS, IDLE_FADE_MS, OPEN_DELAY_MS, SYNC_LABEL_TICK_MS } from '../../shared/config'
import type { Layout } from '../../shared/layout'
import { isSyncStatus } from '../../shared/sync-status'
import type { SyncStatus } from '../../shared/sync-status'
import type { Task } from '../../shared/types'

export function useTasks(): Task[] {
  const [tasks, setTasks] = useState<Task[]>([])
  useEffect(() => {
    let alive = true
    void window.drift.getTasks().then((t) => alive && setTasks(t))
    const off = window.drift.onTasks(setTasks)
    return () => {
      alive = false
      off()
    }
  }, [])
  return tasks
}

export function useSyncStatus(): { status: SyncStatus; now: number } {
  const [status, setStatus] = useState<SyncStatus>({ state: 'off' })
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    let alive = true
    const accept = (s: unknown): void => {
      if (alive && isSyncStatus(s)) {
        setStatus(s)
        setNow(Date.now())
      }
    }
    void window.drift.getSyncStatus().then(accept)
    const off = window.drift.onSyncStatus(accept)
    // Re-word "synced N min ago" as time passes.
    const tick = window.setInterval(() => setNow(Date.now()), SYNC_LABEL_TICK_MS)
    return () => {
      alive = false
      off()
      window.clearInterval(tick)
    }
  }, [])
  return { status, now }
}

export function useLayout(): Layout | null {
  const [layout, setLayout] = useState<Layout | null>(null)
  useEffect(() => {
    let alive = true
    void window.drift.getLayout().then((l) => alive && l && setLayout(l))
    const off = window.drift.onLayout(setLayout)
    return () => {
      alive = false
      off()
    }
  }, [])
  return layout
}

export type Zone = 'ball' | 'panel' | null

/**
 * True while a title edit or add-box input has focus, keyboard focus is on the orb or in the panel,
 * or a rename failed and its error is showing:
 * the panel must neither close nor fade then.
 */
function isEditing(): boolean {
  // hasFocus: after switching apps the input is still activeElement, but nobody is typing in it.
  const typing = document.hasFocus() && !!document.activeElement?.matches('[data-edit-input]')
  return typing || keyboardFocusHeld() || !!document.querySelector('[data-testid="edit-error"]')
}

/** Keyboard focus is on the orb or anywhere inside the panel: keep the panel open and awake. */
function keyboardFocusHeld(): boolean {
  const el = document.activeElement
  if (!document.hasFocus() || !el) return false
  // focus-visible: a mouse click also focuses buttons, and must not pin the panel open.
  if (!el.matches(':focus-visible')) return false
  return !!el.closest('[data-testid="panel"]') || el.matches('[data-zone="ball"]')
}

export interface Shell {
  open: boolean
  pinned: boolean
  faded: boolean
  togglePin: () => void
  /** The ball was clicked (not dragged). */
  ballClicked: () => void
  /** The orb gained keyboard focus: open the panel. */
  ballFocused: () => void
  dragStarted: () => void
  dragEnded: () => void
}

/**
 * Hover, open/close, pin and idle-fade behaviour. Elements opt in as hit areas
 * with data-zone="ball" or data-zone="panel"; everywhere else the window is
 * click-through (the main process is told whenever that changes).
 */
export function useShell(): Shell {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [faded, setFaded] = useState(false)

  const zone = useRef<Zone>(null)
  const pinnedRef = useRef(false)
  const openRef = useRef(false)
  const dragging = useRef(false)
  // After a click or drag the panel should not pop open until the pointer leaves and returns.
  const suppressOpen = useRef(false)
  const openTimer = useRef<number>(undefined)
  const closeTimer = useRef<number>(undefined)
  const idleTimer = useRef<number>(undefined)

  const setOpenBoth = useCallback((v: boolean) => {
    openRef.current = v
    setOpen(v)
  }, [])

  const touch = useCallback(() => {
    window.clearTimeout(idleTimer.current)
    setFaded(false)
    idleTimer.current = window.setTimeout(() => {
      if (zone.current === null && !isEditing()) setFaded(true)
    }, IDLE_FADE_MS)
  }, [])

  const scheduleClose = useCallback(() => {
    window.clearTimeout(closeTimer.current)
    if (!openRef.current || pinnedRef.current) return
    closeTimer.current = window.setTimeout(() => {
      if (zone.current === null && !pinnedRef.current && !isEditing()) setOpenBoth(false)
    }, CLOSE_DELAY_MS)
  }, [setOpenBoth])

  const enterZone = useCallback(
    (next: Zone) => {
      // While the orb is being dragged the window can lag the pointer, so leave/enter events
      // are unreliable: never go click-through mid-drag. The next move after release resyncs.
      if (dragging.current) return
      const prev = zone.current
      zone.current = next
      if (prev === next) return
      window.drift.setIgnoreMouse(next === null)
      touch()
      if (next === null) {
        suppressOpen.current = false
        window.clearTimeout(openTimer.current)
        scheduleClose()
        return
      }
      window.clearTimeout(closeTimer.current)
      if (next === 'ball' && !openRef.current && !suppressOpen.current && !dragging.current) {
        window.clearTimeout(openTimer.current)
        openTimer.current = window.setTimeout(() => {
          if (zone.current !== null && !dragging.current) setOpenBoth(true)
        }, OPEN_DELAY_MS)
      }
    },
    [scheduleClose, setOpenBoth, touch],
  )

  useEffect(() => {
    const onMove = (e: PointerEvent | MouseEvent): void => {
      const el = (e.target as Element | null)?.closest?.('[data-zone]')
      const z = (el?.getAttribute('data-zone') as Zone | null) ?? null
      enterZone(z)
      if (z) touch()
    }
    const onLeave = (): void => enterZone(null)
    const onActivity = (): void => touch()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('mousemove', onMove)
    document.addEventListener('mouseleave', onLeave)
    window.addEventListener('keydown', onActivity)
    // Leaving an edit input restarts the idle and close clocks that were held back while it had focus.
    const onFocusOut = (e: FocusEvent): void => {
      if (!(e.target as Element | null)?.closest?.('[data-edit-input], [data-testid="panel"], [data-zone="ball"]')) return
      touch()
      scheduleClose()
    }
    document.addEventListener('focusout', onFocusOut)
    touch() // start the idle clock so the ball fades even if never hovered
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
      window.removeEventListener('keydown', onActivity)
      document.removeEventListener('focusout', onFocusOut)
      window.clearTimeout(openTimer.current)
      window.clearTimeout(closeTimer.current)
      window.clearTimeout(idleTimer.current)
    }
  }, [enterZone, scheduleClose, touch])

  // A pinned panel left idle fades; it then syncs at the slow rate, so it can't eat the daily request budget.
  useEffect(() => window.drift.setPanelOpen(open && !faded), [open, faded])

  const setPin = useCallback(
    (v: boolean) => {
      pinnedRef.current = v
      setPinned(v)
      if (v) {
        window.clearTimeout(closeTimer.current)
        setOpenBoth(true)
      } else {
        scheduleClose()
      }
    },
    [scheduleClose, setOpenBoth],
  )

  return {
    open,
    pinned,
    faded,
    togglePin: () => setPin(!pinnedRef.current),
    ballClicked: () => {
      suppressOpen.current = true
      setPin(!pinnedRef.current)
    },
    ballFocused: () => {
      window.clearTimeout(closeTimer.current)
      setOpenBoth(true)
      touch()
    },
    dragStarted: () => {
      dragging.current = true
      suppressOpen.current = true
      window.clearTimeout(openTimer.current)
      window.clearTimeout(closeTimer.current)
      setOpenBoth(false)
    },
    dragEnded: () => {
      dragging.current = false
      if (pinnedRef.current) setOpenBoth(true)
      touch()
    },
  }
}
