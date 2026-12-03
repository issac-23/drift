import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/ipc'
import type { DriftApi } from '../shared/ipc'
import { TASK_CHANNELS } from '../shared/task-channels'
import type { TaskOpMethods } from '../shared/task-ops'

function subscribe<T>(channel: string, cb: (value: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, value: T): void => cb(value)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const taskOps = Object.fromEntries(
  Object.entries(TASK_CHANNELS).map(([name, channel]) => [name, (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)]),
) as TaskOpMethods

const api: DriftApi = {
  ...taskOps,
  getTasks: () => ipcRenderer.invoke(CH.getTasks),
  onTasks: (cb) => subscribe(CH.tasks, cb),
  setIgnoreMouse: (ignore) => ipcRenderer.send(CH.ignoreMouse, ignore),
  getSyncStatus: () => ipcRenderer.invoke(CH.getSyncStatus),
  onSyncStatus: (cb) => subscribe(CH.syncStatus, cb),
  getLayout: () => ipcRenderer.invoke(CH.getLayout),
  onLayout: (cb) => subscribe(CH.layout, cb),
  dragStart: () => ipcRenderer.send(CH.dragStart),
  dragMove: (dx, dy) => ipcRenderer.send(CH.dragMove, dx, dy),
  dragEnd: () => ipcRenderer.send(CH.dragEnd),
  setPanelOpen: (open) => ipcRenderer.send(CH.panelOpen, open),
}

contextBridge.exposeInMainWorld('drift', api)
