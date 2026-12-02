/** What the panel shows about syncing. `at` is the epoch ms of the last good sync, if any. */
export type SyncStatus =
  | { state: 'off' }
  | { state: 'syncing'; at: number | null }
  | { state: 'synced'; at: number }
  | { state: 'offline'; at: number | null }
  | { state: 'rejected'; at: number | null }

/** Shape check for a status that crossed IPC. */
export function isSyncStatus(v: unknown): v is SyncStatus {
  if (typeof v !== 'object' || v === null) return false
  const s = v as { state?: unknown; at?: unknown }
  const finite = typeof s.at === 'number' && Number.isFinite(s.at)
  switch (s.state) {
    case 'off':
      return true
    case 'synced':
      return finite
    case 'syncing':
    case 'offline':
    case 'rejected':
      return finite || s.at === null
    default:
      return false
  }
}

/** Tooltip text for the sync dot. */
export function syncLabel(s: SyncStatus, now: number): string {
  switch (s.state) {
    case 'off':
      return 'sync off'
    case 'syncing':
      return 'syncing…'
    case 'offline':
      return 'offline, will retry'
    case 'rejected':
      return 'key rejected, check sync.json'
    case 'synced': {
      const mins = Math.floor(Math.max(0, now - s.at) / 60_000)
      if (mins < 1) return 'synced just now'
      if (mins < 60) return `synced ${mins} min ago`
      return `synced ${Math.floor(mins / 60)} h ago`
    }
  }
}
