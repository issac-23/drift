import path from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, Tray } from 'electron'
import {
  BALL_SIZE,
  DEFAULT_MARGIN,
  POSITION_SAVE_DEBOUNCE_MS,
  RENDERER_CRASH_WINDOW_MS,
  RENDERER_MAX_RELOADS,
  RENDERER_RELOAD_DELAY_MS,
  READ_RETRY_DELAYS_MS,
  WATCH_DEBOUNCE_MS,
  WINDOW_HEIGHT,
  WINDOW_WIDTH,
} from '../shared/config'
import { CH } from '../shared/ipc'
import { clampBall, computeLayout } from '../shared/layout'
import { planLoginItem } from '../shared/login-item'
import type { Layout, Point, Rect } from '../shared/layout'
import { addTask, deleteTask, getDataFile, loadTasks, mergeRemote, setStatus, updateTask } from '../shared/store'
import { runTaskOp, TASK_OPS } from '../shared/task-ops'
import type { TaskOpHandlers, TaskOpName } from '../shared/task-ops'
import type { Task } from '../shared/types'
import { readSettings, writeSettings } from './settings'
import { startFullscreenWatcher } from './fullscreen'
import { watchDataFile } from './watcher'
import { createVisibility } from './visibility'
import { createPointer } from './pointer'
import { createSyncClient, getSyncFile, readSyncSettings, statStamp } from './sync'
import type { SyncClient } from './sync'
import type { SyncStatus } from '../shared/sync-status'

const dataFile = getDataFile()
const settingsFile = path.join(path.dirname(dataFile), 'settings.json')

// A custom data file means a test or side-by-side run: keep it from sharing the
// single-instance lock (which is keyed by the user-data folder) with the real app.
if (process.env.DRIFT_DATA_FILE) {
  app.setPath('userData', path.join(path.dirname(dataFile), 'electron-user-data'))
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let ball: Point = { x: 0, y: 0 }
let layout: Layout | null = null
let lastTasksJson = ''
let lastTasks: Task[] = []
let retryTimer: NodeJS.Timeout | undefined
let saveTimer: NodeJS.Timeout | undefined
let quitting = false
let crashTimes: number[] = []
let stopFullscreenWatch: (() => void) | null = null
let syncClient: SyncClient | null = null
let syncStatus: SyncStatus = { state: 'off' }
// The renderer's panel state; a hidden window counts as closed, even with the panel pinned.
let panelOpen = false
let windowShown = false
const updateSyncActive = (): void => syncClient?.setActive(panelOpen && windowShown)

const liveWin = (): BrowserWindow | null => (win && !win.isDestroyed() ? win : null)
// Created up front so every caller can use it; until the window exists (or once it is gone) it does nothing.
const visibility = createVisibility({
  isVisible: () => liveWin()?.isVisible() ?? false,
  show: () => {
    const w = liveWin()
    w?.showInactive()
    // Windows drops skipTaskbar after a hide and show, so set it again on every show.
    w?.setSkipTaskbar(true)
    w?.setAlwaysOnTop(true, 'screen-saver')
    windowShown = !!w
    updateSyncActive()
  },
  hide: () => {
    liveWin()?.hide()
    windowShown = false
    updateSyncActive()
  },
})

const resourcePath = (name: string): string => path.join(app.getAppPath(), 'resources', name)

function workAreaFor(p: Point): Rect {
  return screen.getDisplayNearestPoint({
    x: Math.round(p.x + BALL_SIZE / 2),
    y: Math.round(p.y + BALL_SIZE / 2),
  }).workArea
}

function defaultBall(): Point {
  const wa = screen.getPrimaryDisplay().workArea
  return {
    x: wa.x + wa.width - BALL_SIZE - DEFAULT_MARGIN,
    y: wa.y + wa.height - BALL_SIZE - DEFAULT_MARGIN,
  }
}

function applyBounds(x: number, y: number): void {
  // Always give the full size: on scaled displays a bare setPosition can nudge the size.
  win?.setBounds({ x: Math.round(x), y: Math.round(y), width: WINDOW_WIDTH, height: WINDOW_HEIGHT })
}

/** Clamp the ball onto a visible display, then place the window and tell the renderer. */
function relayout(): void {
  if (!win || win.isDestroyed()) return
  ball = clampBall(ball, workAreaFor(ball))
  layout = computeLayout(ball, workAreaFor(ball))
  applyBounds(layout.window.x, layout.window.y)
  win.webContents.send(CH.layout, layout)
}

function scheduleSave(): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => writeSettings(settingsFile, { ball }), POSITION_SAVE_DEBOUNCE_MS)
}

const pointer = createPointer({
  setIgnore: (ignore) => {
    if (ignore) liveWin()?.setIgnoreMouseEvents(true, { forward: true })
    else liveWin()?.setIgnoreMouseEvents(false)
  },
  ball: () => ball,
  layout: () => layout,
  workAreaFor,
  move: (p, w) => {
    ball = p
    applyBounds(w.x, w.y)
  },
  relayout,
  scheduleSave,
})

let lastReadError = ''
let lastStatusJson = ''

/** Read the list; on a transient read error (EBUSY/EPERM from a scanner or sync client) keep the last good one. */
function readTasksSafe(): Task[] | null {
  try {
    return loadTasks()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg !== lastReadError) console.error(`could not read tasks: ${msg}`)
    lastReadError = msg
    return null
  }
}

function pushTasks(force = false, attempt = 0): void {
  if (!win || win.isDestroyed()) return
  clearTimeout(retryTimer)
  const tasks = readTasksSafe()
  if (!tasks) {
    const delay = READ_RETRY_DELAYS_MS[attempt]
    if (delay !== undefined) retryTimer = setTimeout(() => pushTasks(force, attempt + 1), delay)
    return
  }
  lastReadError = ''
  lastTasks = tasks
  const json = JSON.stringify(tasks)
  if (!force && json === lastTasksJson) return
  lastTasksJson = json
  win.webContents.send(CH.tasks, tasks)
}

function setSyncStatus(s: SyncStatus): void {
  // The brief "syncing" between two good cycles isn't worth a panel redraw.
  if (s.state === 'syncing' && syncStatus.state === 'synced') return
  syncStatus = s
  const json = JSON.stringify(s)
  if (json === lastStatusJson) return
  lastStatusJson = json
  if (win && !win.isDestroyed()) win.webContents.send(CH.syncStatus, s)
}

/** Start the sync client; it re-reads sync.json every cycle, so editing or creating the file needs no restart. */
function startSync(): void {
  // sync.json is re-read every cycle: log each distinct message once, not every cycle.
  let lastLog = ''
  const logOnce = (msg: string): void => {
    if (msg === lastLog) return
    lastLog = msg
    console.log(msg)
  }
  syncClient = createSyncClient({
    getSettings: () => readSyncSettings(getSyncFile(dataFile), logOnce),
    fetch,
    loadLocal: () => loadTasks({ includeDeleted: true }),
    mergeRemote,
    onStatus: setSyncStatus,
    fileStamp: () => statStamp(dataFile),
  })
  syncClient.start()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    title: 'drift',
    icon: resourcePath('icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setMenu(null)
  // Click-through until the renderer reports the pointer is over the ball or panel.
  pointer.reset()

  // The renderer must never navigate away or open other windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  win.once('ready-to-show', () => {
    relayout()
    pushTasks(true)
    win?.webContents.send(CH.syncStatus, syncStatus)
    visibility.apply()
  })
  win.on('closed', () => {
    win = null
  })
  // A crashed page leaves a transparent window that shows nothing, so reload it.
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit' || quitting) return
    pointer.reset()
    // A page that is not reloaded never reports the panel closed.
    panelOpen = false
    updateSyncActive()
    const now = Date.now()
    crashTimes = crashTimes.filter((t) => now - t < RENDERER_CRASH_WINDOW_MS)
    crashTimes.push(now)
    if (crashTimes.length > RENDERER_MAX_RELOADS) {
      console.error(`renderer gone (${details.reason}); too many crashes, not reloading`)
      return
    }
    console.error(`renderer gone (${details.reason}), reloading`)
    lastTasksJson = ''
    setTimeout(() => win?.webContents.reload(), RENDERER_RELOAD_DELAY_MS * crashTimes.length)
  })
  win.webContents.on('did-finish-load', () => {
    if (!layout) return
    win?.webContents.send(CH.syncStatus, syncStatus)
    win?.webContents.send(CH.layout, layout)
    pushTasks(true)
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

function startWatchingFullscreen(): void {
  stopFullscreenWatch = startFullscreenWatcher(
    () => {
      if (!win || win.isDestroyed()) return null
      const h = win.getNativeWindowHandle()
      return h.length >= 8 ? h.readBigUInt64LE(0) : BigInt(h.readUInt32LE(0))
    },
    (fullscreen) => visibility.fullscreen(fullscreen),
  )
}

/** Tray "Reload": clears the crash count, so it also works after automatic reloads gave up. */
function reloadPage(): void {
  if (!win || win.isDestroyed()) return
  crashTimes = []
  pointer.reset()
  lastTasksJson = ''
  visibility.reload()
  win.webContents.reload()
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(resourcePath('tray.png')))
  tray.setToolTip('drift')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show/Hide', click: () => visibility.trayToggle() },
      { label: 'Reload', click: reloadPage },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true
          app.quit()
        },
      },
    ]),
  )
  tray.on('click', () => visibility.trayToggle())
}

// ---- IPC: every argument is validated here, whatever the renderer sends ----

const fromWindow = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
  !!win && e.sender === win.webContents

const isDelta = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 100000

function registerIpc(): void {
  ipcMain.handle(CH.getTasks, (e): Task[] => (fromWindow(e) ? (readTasksSafe() ?? lastTasks) : []))
  ipcMain.handle(CH.getSyncStatus, (e): SyncStatus => (fromWindow(e) ? syncStatus : { state: 'off' }))
  ipcMain.handle(CH.getLayout, (e) => (fromWindow(e) ? layout : null))

  const taskHandlers: TaskOpHandlers = { addTask, setStatus, updateTask, deleteTask }
  for (const name of Object.keys(TASK_OPS) as TaskOpName[]) {
    ipcMain.handle(TASK_OPS[name].channel, (e, ...args: unknown[]) => {
      if (!fromWindow(e)) return
      // The file watcher pushes the new list to the panel; it is the one "tasks changed" path.
      runTaskOp(name, args, taskHandlers)
    })
  }

  ipcMain.on(CH.ignoreMouse, (e, ignore: unknown) => {
    if (fromWindow(e) && typeof ignore === 'boolean') pointer.setIgnore(ignore)
  })

  ipcMain.on(CH.panelOpen, (e, open: unknown) => {
    if (!fromWindow(e) || typeof open !== 'boolean') return
    panelOpen = open
    updateSyncActive()
  })

  ipcMain.on(CH.dragStart, (e) => {
    if (fromWindow(e)) pointer.dragStart()
  })
  ipcMain.on(CH.dragMove, (e, dx: unknown, dy: unknown) => {
    if (fromWindow(e) && isDelta(dx) && isDelta(dy)) pointer.dragMove(dx, dy)
  })
  ipcMain.on(CH.dragEnd, (e) => {
    if (fromWindow(e)) pointer.dragEnd()
  })
}

// ---- app lifecycle ----

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    visibility.secondInstance()
  })

  // Only the installed app starts at login; never register the dev electron.exe.
  // A portable exe unpacks itself to a temp folder, so point the login item at the real exe.
  // Register once only: on Windows, setting it again re-enables the StartupApproved entry and
  // would undo the user turning drift off in Task Manager.
  // If the exe has moved since then, register once more for the new path.
  // A custom data file means a test run, which must not touch the real login item.
  if (app.isPackaged && !process.env.DRIFT_DATA_FILE) {
    const exePath = process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath
    const saved = readSettings(settingsFile)
    const plan = planLoginItem(saved, exePath)
    if (plan.register) {
      if (plan.remove) app.setLoginItemSettings({ openAtLogin: false, path: plan.remove })
      app.setLoginItemSettings({ openAtLogin: true, path: exePath })
      writeSettings(settingsFile, { loginItemRegistered: true, loginItemPath: exePath })
    } else if (plan.backfillPath) {
      writeSettings(settingsFile, { loginItemPath: exePath })
    }
  }

  // The tray is the only way out, so closing every window must not quit.
  app.on('will-quit', () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      writeSettings(settingsFile, { ball })
    }
    stopFullscreenWatch?.()
    syncClient?.stop()
  })
  app.on('window-all-closed', () => {
    if (quitting) app.quit()
  })

  void app.whenReady().then(() => {
    ball = readSettings(settingsFile).ball ?? defaultBall()
    registerIpc()
    createWindow()
    createTray()
    startWatchingFullscreen()
    startSync()
    watchDataFile(dataFile, WATCH_DEBOUNCE_MS, () => {
      pushTasks()
      syncClient?.onLocalChange()
    })

    const onDisplayChange = (): void => relayout()
    screen.on('display-metrics-changed', onDisplayChange)
    screen.on('display-removed', onDisplayChange)
    screen.on('display-added', onDisplayChange)
  })
}
