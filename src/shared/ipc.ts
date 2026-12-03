import type { Task } from './types'
import type { Layout } from './layout'
import type { SyncStatus } from './sync-status'
import type { TaskOpMethods } from './task-ops'

/** The typed bridge the preload script exposes to the renderer as window.drift. The task operations come from TASK_OPS. */
export interface DriftApi extends TaskOpMethods {
  getTasks(): Promise<Task[]>
  onTasks(cb: (tasks: Task[]) => void): () => void
  /** Let mouse events pass through the window (true) or be caught by it (false). */
  setIgnoreMouse(ignore: boolean): void
  getSyncStatus(): Promise<SyncStatus>
  onSyncStatus(cb: (status: SyncStatus) => void): () => void
  getLayout(): Promise<Layout | null>
  onLayout(cb: (layout: Layout) => void): () => void
  dragStart(): void
  dragMove(dx: number, dy: number): void
  dragEnd(): void
  /** The panel opened or closed, so main can sync often only while it is open. */
  setPanelOpen(open: boolean): void
}

export const CH = {
  getTasks: 'tasks:get',
  tasks: 'tasks:changed',
  ignoreMouse: 'window:ignore-mouse',
  getSyncStatus: 'sync:get-status',
  syncStatus: 'sync:status',
  getLayout: 'window:get-layout',
  layout: 'window:layout',
  dragStart: 'window:drag-start',
  dragMove: 'window:drag-move',
  dragEnd: 'window:drag-end',
  panelOpen: 'window:panel-open',
} as const
