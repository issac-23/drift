// Sync with the private tend API: POST the local tasks the server lacks, fold the merged list back in.
// The local file is the offline queue, so a failed cycle just tries again later.
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  MAX_TITLE_LENGTH,
  SYNC_BACKOFF_MS,
  SYNC_BATCH_SIZE,
  SYNC_DEBOUNCE_MS,
  SYNC_FULL_PULL_MS,
  SYNC_INTERVAL_CLOSED_MS,
  SYNC_INTERVAL_OPEN_MS,
  SYNC_LOCAL_READ_RETRY_MS,
  SYNC_TIMEOUT_MS,
} from '../shared/config'
import type { SyncStatus } from '../shared/sync-status'
import type { Task } from '../shared/types'

export interface SyncSettings {
  /** Base address of the tend deployment. */
  url: string
  key: string
}

const SettingsSchema = z.object({
  url: z.url().refine((u) => {
    const p = new URL(u)
    // Plain http only for a server on this machine (tests, local dev).
    return (
      p.protocol === 'https:' ||
      (p.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(p.hostname))
    )
  }, 'url must be https'),
  key: z.string().min(1),
})

/** DRIFT_SYNC_FILE if set, otherwise sync.json beside the data file (~/.drift/sync.json normally). */
export function getSyncFile(dataFile: string): string {
  return process.env.DRIFT_SYNC_FILE || path.join(path.dirname(dataFile), 'sync.json')
}

/** Settings, or null (sync off) when the file is missing or invalid. Never logs the key. */
export function readSyncSettings(file: string, log: (msg: string) => void = console.log): SyncSettings | null {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') log('sync: off (no sync.json)')
    else log('sync: off (sync.json could not be read)')
    return null
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    log('sync: off (sync.json is not valid JSON)')
    return null
  }
  const parsed = SettingsSchema.safeParse(json)
  if (!parsed.success) {
    // Paths and messages only: never the values, which include the key.
    const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ')
    log(`sync: off (sync.json is invalid: ${why})`)
    return null
  }
  return parsed.data
}

/** Where to send requests: <url>/api/tasks, whatever trailing slash the setting has. */
export function tasksEndpoint(baseUrl: string): string {
  const u = new URL(baseUrl)
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/api/tasks`
  u.search = ''
  u.hash = ''
  return u.toString()
}

// The server refuses a whole batch over one bad task, so only send tasks it will accept.
const WireTaskSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  title: z.string().min(1).max(MAX_TITLE_LENGTH),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(),
})

const ResponseSchema = z.object({
  tasks: z.array(z.unknown()),
  rejected: z.array(z.string()).optional(),
  /** Sent only by a server that understands `since`: `tasks` is then what changed after it, up to this revision. */
  rev: z.number().optional(),
  /** More changes are waiting after `rev`. */
  more: z.boolean().optional(),
})

export interface SyncDeps {
  /** Read at the start of every cycle, so a changed or newly created sync.json takes effect; null means sync is off. */
  getSettings: () => SyncSettings | null
  fetch: typeof fetch
  /** Every valid local task, soft-deleted included. */
  loadLocal: () => Task[]
  /** Fold the server's tasks into the local file; true when the file changed. */
  mergeRemote: (remote: unknown[]) => boolean
  onStatus?: (status: SyncStatus) => void
  log?: (msg: string) => void
  /** A cheap fingerprint of the local file, to tell our own merge writes from other changes. */
  fileStamp?: () => string | null
  now?: () => number
  /** Gap between cycles while the panel is closed. */
  intervalMs?: number
  /** Gap between cycles while the panel is open. */
  openIntervalMs?: number
  debounceMs?: number
  timeoutMs?: number
  backoffMs?: number[]
}

class KeyRejectedError extends Error {
  constructor() {
    super('server rejected the key (401)')
  }
}

export interface SyncClient {
  /** Run one cycle now (or join the one in progress); resolves true when it succeeded. */
  syncNow(): Promise<boolean>
  /** Run the first cycle and then the periodic ones. */
  start(): void
  stop(): void
  /** The local file changed: sync soon, unless the change was our own merge. */
  onLocalChange(): void
  /** The panel opened (sync now, then often) or closed (sync rarely). */
  setActive(active: boolean): void
}

export function createSyncClient(deps: SyncDeps): SyncClient {
  const log = deps.log ?? console.log
  const now = deps.now ?? Date.now
  const interval = deps.intervalMs ?? SYNC_INTERVAL_CLOSED_MS
  const openInterval = deps.openIntervalMs ?? SYNC_INTERVAL_OPEN_MS
  const debounce = deps.debounceMs ?? SYNC_DEBOUNCE_MS
  const timeout = deps.timeoutMs ?? SYNC_TIMEOUT_MS
  const backoff = deps.backoffMs ?? SYNC_BACKOFF_MS
  let lastOk: number | null = null
  let failures = 0
  let running: Promise<boolean> | null = null
  let rerun = false
  let scheduling = false
  let closed = false
  let active = false
  let timer: NodeJS.Timeout | undefined
  let debounceTimer: NodeJS.Timeout | undefined
  let ownStamp: string | null = null
  const loggedRejected = new Set<string>()
  let loggedSkipped = 0
  let lastFailure = ''
  // id -> updatedAt (ms) of the server's tasks after the last successful cycle, for the settings it was against.
  // The server bills per task it is sent, so only tasks newer than this go up; empty means ask before sending.
  let known = new Map<string, number>()
  let knownFor = ''
  // The server revision `known` is up to date with; 0 when the server has none.
  let since = 0
  let lastFull = 0

  const status = (s: SyncStatus): void => deps.onStatus?.(s)

  async function post(settings: SyncSettings, batch: Task[], cursor: number): Promise<z.infer<typeof ResponseSchema>> {
    const res = await deps.fetch(`${tasksEndpoint(settings.url)}?since=${cursor}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.key}` },
      body: JSON.stringify({ tasks: batch }),
      signal: AbortSignal.timeout(timeout),
    })
    if (res.status === 401) throw new KeyRejectedError()
    if (!res.ok) throw new Error(`server answered ${res.status}`)
    return ResponseSchema.parse(await res.json())
  }

  async function cycle(): Promise<boolean> {
    try {
      const settings = deps.getSettings()
      if (!settings) {
        failures = 0
        lastFailure = ''
        status({ state: 'off' })
        return false
      }
      let local: Task[]
      for (let attempt = 0; ; attempt++) {
        try {
          local = deps.loadLocal()
          break
        } catch (err) {
          const wait = SYNC_LOCAL_READ_RETRY_MS[attempt]
          if (wait === undefined) throw err
          await new Promise((r) => setTimeout(r, wait))
        }
      }
      const valid = local.filter((t) => WireTaskSchema.safeParse(t).success)
      const skipped = local.length - valid.length
      if (skipped > 0 && skipped !== loggedSkipped) {
        log(`sync: ${skipped} local task(s) the server would refuse are not being synced`)
      }
      loggedSkipped = skipped

      // A different server or key may hold nothing of ours: start over.
      const settingsId = `${settings.url}\n${settings.key}`
      if (settingsId !== knownFor) {
        known = new Map()
        knownFor = settingsId
      }

      const rejected: string[] = []
      // A change list never repeats a task this file has since lost (set aside as corrupt, or an old copy
      // restored), so ask for everything when the file is behind what the server had.
      const localAt = new Map(local.map((t) => [t.id, Date.parse(t.updatedAt)]))
      const behind = [...known].some(([id, at]) => !(localAt.get(id)! >= at))
      const full = since === 0 || known.size === 0 || behind || now() - lastFull >= SYNC_FULL_PULL_MS
      const startedAt = now()
      let cursor = full ? 0 : since
      const seen = new Map(full ? [] : known)
      const exchange = async (batch: Task[]): Promise<void> => {
        let received: unknown[] = []
        for (let more = true; more; batch = []) {
          const reply = await post(settings, batch, cursor)
          rejected.push(...(reply.rejected ?? []))
          received = received.concat(reply.tasks)
          const rev = reply.rev ?? 0
          // Every reply without revisions is the whole list; a lower revision means the server started over.
          if (reply.rev === undefined || rev < cursor) {
            seen.clear()
            cursor = 0
          }
          more = reply.more === true && rev > cursor
          cursor = rev
          for (const t of reply.tasks) {
            const { id, updatedAt } = (t ?? {}) as { id?: unknown; updatedAt?: unknown }
            if (typeof id === 'string' && typeof updatedAt === 'string') seen.set(id, Date.parse(updatedAt))
          }
        }
        // Once for all pages: every merge re-reads the whole file.
        // Stamped at once: an edit made while a later request is in flight must not pass for our own write.
        if (received.length > 0 && deps.mergeRemote(received)) ownStamp = deps.fileStamp?.() ?? null
      }
      // With nothing known, look before sending: the server usually has most of the list already.
      const pulled = known.size === 0
      if (pulled) {
        await exchange([])
        known = seen
      }
      // Not `<`: an id the server lacks, or holds with an unreadable date, must be sent.
      const sendable = valid.filter((t) => !(known.get(t.id)! >= Date.parse(t.updatedAt)))
      // At least one request, so a device with nothing to send still receives.
      for (let i = 0; i < sendable.length || (i === 0 && !pulled); i += SYNC_BATCH_SIZE) {
        await exchange(sendable.slice(i, i + SYNC_BATCH_SIZE))
      }
      known = seen
      since = cursor
      if (full) lastFull = startedAt

      const fresh = rejected.filter((id) => !loggedRejected.has(id))
      if (fresh.length > 0) {
        for (const id of fresh) loggedRejected.add(id)
        log(`sync: server rejected ${fresh.length} task(s) (clock too far ahead?): ${fresh.join(', ')}`)
      }
      if (lastFailure) log('sync: back online')
      failures = 0
      lastFailure = ''
      lastOk = now()
      status({ state: 'synced', at: lastOk })
      return true
    } catch (err) {
      // A cycle that failed part way may have left the server in any state: look at it again next time.
      known = new Map()
      failures++
      const reason = err instanceof Error ? err.message : 'unknown error'
      // The same failure over and over is logged once.
      if (reason !== lastFailure) log(`sync: failed (${reason}); will retry`)
      lastFailure = reason
      status({ state: err instanceof KeyRejectedError ? 'rejected' : 'offline', at: lastOk })
      return false
    }
  }

  function schedule(): void {
    clearTimeout(timer)
    if (!scheduling || closed) return
    const wait = failures > 0 ? backoff[Math.min(failures, backoff.length) - 1] : active ? openInterval : interval
    timer = setTimeout(() => void syncNow(), wait)
  }

  function syncNow(): Promise<boolean> {
    if (running) {
      rerun = true
      return running
    }
    const p: Promise<boolean> = (async () => {
      let ok = await cycle()
      // A change that arrived mid-cycle is not in what was sent: go once more.
      while (rerun && ok && !closed) {
        rerun = false
        ok = await cycle()
      }
      rerun = false
      return ok
    })().finally(() => {
      running = null
      schedule()
    })
    running = p
    return p
  }

  return {
    syncNow,
    start() {
      scheduling = true
      status({ state: 'syncing', at: lastOk })
      void syncNow()
    },
    stop() {
      closed = true
      clearTimeout(timer)
      clearTimeout(debounceTimer)
    },
    onLocalChange() {
      if (!scheduling || closed) return
      if (ownStamp !== null && deps.fileStamp?.() === ownStamp) return
      // While backing off, a fresh local change pulls the next retry in to the debounce,
      // so a task added right after the network returns doesn't wait out a long backoff.
      if (failures > 0) {
        clearTimeout(timer)
        timer = setTimeout(() => void syncNow(), debounce)
        return
      }
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => void syncNow(), debounce)
    },
    setActive(next) {
      if (next === active) return
      active = next
      // A cycle in flight reschedules itself with the new interval when it ends.
      if (!scheduling || closed || running) return
      // While backing off, opening or closing the panel leaves the retry where it is.
      if (failures > 0) return
      if (active) {
        clearTimeout(debounceTimer)
        void syncNow()
      } else {
        schedule()
      }
    },
  }
}

/** size and mtime of a file as one string, or null when it is missing. */
export function statStamp(file: string): string | null {
  try {
    const s = fs.statSync(file)
    return `${s.size}:${s.mtimeMs}`
  } catch {
    return null
  }
}
