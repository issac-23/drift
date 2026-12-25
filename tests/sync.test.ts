import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSyncClient, getSyncFile, readSyncSettings, tasksEndpoint } from '../src/main/sync'
import type { SyncClient } from '../src/main/sync'
import { loadTasks, mergeRemote } from '../src/shared/store'
import { isSyncStatus, syncLabel } from '../src/shared/sync-status'
import type { SyncStatus } from '../src/shared/sync-status'
import type { Task } from '../src/shared/types'

const TEST_KEY = 'test-key-not-real'
const T1 = '2026-01-01T10:00:00.000Z'
const T2 = '2026-01-01T11:00:00.000Z'
const T3 = '2026-01-01T12:00:00.000Z'
const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'
const ID_C = '33333333-3333-4333-8333-333333333333'

function task(over: Partial<Task> = {}): Task {
  return { id: ID_A, title: 'a', category: 'work', status: 'todo', createdAt: T1, updatedAt: T1, deletedAt: null, ...over }
}

let dir: string
const savedData = process.env.DRIFT_DATA_FILE
const savedSync = process.env.DRIFT_SYNC_FILE

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-sync-'))
})
afterEach(() => {
  vi.useRealTimers()
  if (savedData === undefined) delete process.env.DRIFT_DATA_FILE
  else process.env.DRIFT_DATA_FILE = savedData
  if (savedSync === undefined) delete process.env.DRIFT_SYNC_FILE
  else process.env.DRIFT_SYNC_FILE = savedSync
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('sync settings', () => {
  const write = (v: unknown): string => {
    const f = path.join(dir, 'sync.json')
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v))
    return f
  }

  it('reads a valid file', () => {
    expect(readSyncSettings(write({ url: 'https://example.test', key: TEST_KEY }), () => {})).toEqual({
      url: 'https://example.test',
      key: TEST_KEY,
    })
  })

  it('is off, and logs without the key, for a missing or invalid file', () => {
    const log = vi.fn()
    expect(readSyncSettings(path.join(dir, 'nope.json'), log)).toBeNull()
    expect(readSyncSettings(write('{ not json'), log)).toBeNull()
    expect(readSyncSettings(write({ url: 'http://example.test', key: TEST_KEY }), log)).toBeNull()
    expect(readSyncSettings(write({ url: 'https://example.test', key: '' }), log)).toBeNull()
    expect(readSyncSettings(write({ url: 'https://example.test' }), log)).toBeNull()
    expect(log).toHaveBeenCalledTimes(5)
    expect(JSON.stringify(log.mock.calls)).not.toContain(TEST_KEY)
  })

  it('finds the file from DRIFT_SYNC_FILE, else beside the data file', () => {
    process.env.DRIFT_SYNC_FILE = path.join(dir, 'x.json')
    expect(getSyncFile(path.join(dir, 'tasks.json'))).toBe(path.join(dir, 'x.json'))
    delete process.env.DRIFT_SYNC_FILE
    expect(getSyncFile(path.join(dir, 'tasks.json'))).toBe(path.join(dir, 'sync.json'))
  })

  it('builds the endpoint', () => {
    expect(tasksEndpoint('https://example.test')).toBe('https://example.test/api/tasks')
    expect(tasksEndpoint('https://example.test/')).toBe('https://example.test/api/tasks')
  })
})

describe('sync status helpers', () => {
  it('validates and words statuses', () => {
    expect(isSyncStatus({ state: 'synced', at: 5 })).toBe(true)
    expect(isSyncStatus({ state: 'offline', at: null })).toBe(true)
    expect(isSyncStatus({ state: 'synced' })).toBe(false)
    expect(isSyncStatus({ state: 'bogus' })).toBe(false)
    expect(isSyncStatus(null)).toBe(false)
    const min = 60_000
    expect(syncLabel({ state: 'synced', at: 0 }, 2 * min + 5)).toBe('synced 2 min ago')
    expect(syncLabel({ state: 'offline', at: null }, 0)).toBe('offline, will retry')
    expect(syncLabel({ state: 'off' }, 0)).toBe('sync off')
    expect(isSyncStatus({ state: 'rejected', at: null })).toBe(true)
    expect(syncLabel({ state: 'rejected', at: null }, 0)).toBe('key rejected, check sync.json')
  })
})

interface TestServer {
  url: string
  store: Map<string, Task>
  close: () => Promise<void>
}

/** A tiny in-memory version of the server: bearer auth, strictly-newer-wins merge, future skew rejected. */
function startServer(): Promise<TestServer> {
  const store = new Map<string, Task>()
  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) {
      send(401, { error: 'unauthorized' })
      return
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const rejected: string[] = []
      if (req.method === 'POST') {
        const incoming = (JSON.parse(body) as { tasks: Task[] }).tasks
        for (const t of incoming) {
          if (Date.parse(t.updatedAt) > Date.now() + 5 * 60_000) {
            rejected.push(t.id)
            continue
          }
          const stored = store.get(t.id)
          if (!stored || t.updatedAt > stored.updatedAt) store.set(t.id, t)
        }
      }
      send(200, { tasks: [...store.values()], rejected, serverTime: new Date().toISOString() })
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        store,
        close: () => new Promise((r) => server.close(() => r())),
      }),
    ),
  )
}

/** The store functions read DRIFT_DATA_FILE on every call, so point it at one device's file for each. */
function withFile<T>(file: string, fn: () => T): T {
  process.env.DRIFT_DATA_FILE = file
  return fn()
}

function device(name: string, url: string, log: (m: string) => void = () => {}): { file: string; client: SyncClient } {
  const file = path.join(dir, `${name}.json`)
  const client = createSyncClient({
    getSettings: () => ({ url, key: TEST_KEY }),
    fetch,
    loadLocal: () => withFile(file, () => loadTasks({ includeDeleted: true })),
    mergeRemote: (remote) => withFile(file, () => mergeRemote(remote)),
    log,
  })
  return { file, client }
}

const put = (file: string, tasks: Task[]): void => fs.writeFileSync(file, JSON.stringify({ version: 1, tasks }), 'utf8')
const read = (file: string): Task[] =>
  (JSON.parse(fs.readFileSync(file, 'utf8')).tasks as Task[]).sort((a, b) => a.id.localeCompare(b.id))

describe('two devices through a server', () => {
  let server: TestServer
  beforeEach(async () => {
    server = await startServer()
  })
  afterEach(async () => {
    await server.close()
  })

  // Both start in agreement on A and B, then each edits while offline.
  async function scenario(): Promise<{ laptop: ReturnType<typeof device>; phone: ReturnType<typeof device> }> {
    const laptop = device('laptop', server.url)
    const phone = device('phone', server.url)
    put(laptop.file, [task({ id: ID_A, title: 'a' }), task({ id: ID_B, title: 'b' })])
    put(phone.file, [])
    expect(await laptop.client.syncNow()).toBe(true)
    expect(await phone.client.syncNow()).toBe(true)
    expect(read(phone.file)).toEqual(read(laptop.file))
    // Offline. Laptop: deletes A at T2, adds C. Phone: renames A at T3 (newer than that delete), deletes B at T2.
    put(laptop.file, [
      task({ id: ID_A, title: 'a', updatedAt: T2, deletedAt: T2 }),
      task({ id: ID_B, title: 'b' }),
      task({ id: ID_C, title: 'c from laptop', updatedAt: T2 }),
    ])
    put(phone.file, [
      task({ id: ID_A, title: 'a renamed on phone', updatedAt: T3 }),
      task({ id: ID_B, title: 'b', updatedAt: T2, deletedAt: T2 }),
    ])
    return { laptop, phone }
  }

  function expectConverged(laptop: { file: string }, phone: { file: string }): void {
    const l = read(laptop.file)
    expect(l).toEqual(read(phone.file))
    const byId = new Map(l.map((t) => [t.id, t]))
    // The newer rename beats the older delete; the phone's delete of B and the laptop's new C both arrive.
    expect(byId.get(ID_A)).toMatchObject({ title: 'a renamed on phone', deletedAt: null, updatedAt: T3 })
    expect(byId.get(ID_B)?.deletedAt).toBe(T2)
    expect(byId.get(ID_C)?.title).toBe('c from laptop')
  }

  it('converges when the laptop syncs first', async () => {
    const { laptop, phone } = await scenario()
    await laptop.client.syncNow()
    await phone.client.syncNow()
    await laptop.client.syncNow()
    expectConverged(laptop, phone)
  })

  it('converges when the phone syncs first', async () => {
    const { laptop, phone } = await scenario()
    await phone.client.syncNow()
    await laptop.client.syncNow()
    await phone.client.syncNow()
    expectConverged(laptop, phone)
  })

  it('an older edit loses to a newer delete on the other device', async () => {
    const laptop = device('laptop', server.url)
    const phone = device('phone', server.url)
    put(laptop.file, [task({ updatedAt: T1 })])
    await laptop.client.syncNow()
    await phone.client.syncNow()
    put(laptop.file, [task({ title: 'edit', updatedAt: T2 })])
    put(phone.file, [task({ updatedAt: T3, deletedAt: T3 })])
    await laptop.client.syncNow()
    await phone.client.syncNow()
    await laptop.client.syncNow()
    expect(read(laptop.file)).toEqual(read(phone.file))
    expect(read(laptop.file)[0].deletedAt).toBe(T3)
    expect(withFile(laptop.file, () => loadTasks())).toEqual([])
  })

  it('writes nothing locally once both sides agree', async () => {
    const { laptop, phone } = await scenario()
    await laptop.client.syncNow()
    await phone.client.syncNow()
    await laptop.client.syncNow()
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(laptop.file, old, old)
    await laptop.client.syncNow()
    expect(fs.statSync(laptop.file).mtimeMs).toBe(old.getTime())
  })

  it('logs a rejected future-dated task once and still syncs the rest', async () => {
    const log = vi.fn()
    const d = device('laptop', server.url, log)
    const future = new Date(Date.now() + 3_600_000).toISOString()
    put(d.file, [task({ id: ID_A, updatedAt: future }), task({ id: ID_B, updatedAt: T1 })])
    await d.client.syncNow()
    await d.client.syncNow()
    expect([...server.store.keys()]).toEqual([ID_B])
    expect(log.mock.calls.filter((c) => String(c[0]).includes('rejected'))).toHaveLength(1)
  })

  it('skips local tasks the server would refuse instead of failing the batch', async () => {
    const d = device('laptop', server.url)
    put(d.file, [task({ id: 'not-a-uuid' }), task({ id: ID_A, title: 'x'.repeat(501) }), task({ id: ID_B })])
    expect(await d.client.syncNow()).toBe(true)
    expect([...server.store.keys()]).toEqual([ID_B])
  })
})

describe('sending only what the server lacks', () => {
  let server: TestServer
  beforeEach(async () => {
    server = await startServer()
  })
  afterEach(async () => {
    await server.close()
  })

  // A device whose fetch records the ids of every task it posts, one array per request.
  function recording(settings: () => { url: string; key: string } = () => ({ url: server.url, key: TEST_KEY })) {
    const file = path.join(dir, 'delta.json')
    const sent: string[][] = []
    const net = { down: false }
    const client = createSyncClient({
      getSettings: settings,
      fetch: async (input, init) => {
        sent.push((JSON.parse(String(init?.body)) as { tasks: Task[] }).tasks.map((t) => t.id).sort())
        if (net.down) throw new Error('offline')
        return fetch(input, init)
      },
      loadLocal: () => withFile(file, () => loadTasks({ includeDeleted: true })),
      mergeRemote: (remote) => withFile(file, () => mergeRemote(remote)),
      log: () => {},
    })
    return { file, client, sent, net }
  }

  it('looks first, sends what the server lacks, then nothing while nothing changes', async () => {
    const d = recording()
    put(d.file, [task({ id: ID_A }), task({ id: ID_B, deletedAt: T1 })])
    await d.client.syncNow()
    await d.client.syncNow()
    expect(d.sent).toEqual([[], [ID_A, ID_B], []])
  })

  it('sends only what is newer here when the server already has the rest', async () => {
    const d = recording()
    server.store.set(ID_A, task({ id: ID_A }))
    server.store.set(ID_B, task({ id: ID_B, title: 'old' }))
    server.store.set(ID_C, task({ id: ID_C, title: 'edited on phone', updatedAt: T2 }))
    put(d.file, [task({ id: ID_A }), task({ id: ID_B, title: 'edited here', updatedAt: T2 }), task({ id: ID_C })])
    await d.client.syncNow()
    expect(d.sent).toEqual([[], [ID_B]])
    expect(server.store.get(ID_B)?.title).toBe('edited here')
    expect(read(d.file)[2].title).toBe('edited on phone')
  })

  it('sends only the edited task', async () => {
    const d = recording()
    put(d.file, [task({ id: ID_A }), task({ id: ID_B })])
    await d.client.syncNow()
    put(d.file, [task({ id: ID_A }), task({ id: ID_B, title: 'edited', updatedAt: T2 })])
    await d.client.syncNow()
    expect(d.sent.slice(2)).toEqual([[ID_B]])
    expect(server.store.get(ID_B)?.title).toBe('edited')
  })

  it('re-sends a task the server no longer has', async () => {
    const d = recording()
    put(d.file, [task({ id: ID_A }), task({ id: ID_B })])
    await d.client.syncNow()
    server.store.delete(ID_A)
    await d.client.syncNow()
    await d.client.syncNow()
    expect(d.sent.slice(2)).toEqual([[], [ID_A]])
    expect(server.store.has(ID_A)).toBe(true)
  })

  it('looks again after a failure and when the settings change', async () => {
    let url = server.url
    const d = recording(() => ({ url, key: TEST_KEY }))
    put(d.file, [task({ id: ID_A }), task({ id: ID_B })])
    await d.client.syncNow()
    d.net.down = true
    expect(await d.client.syncNow()).toBe(false)
    d.net.down = false
    await d.client.syncNow()
    await d.client.syncNow()
    url = `${server.url}/`
    await d.client.syncNow()
    expect(d.sent).toEqual([[], [ID_A, ID_B], [], [], [], []])
  })
})

describe('asking only for changes', () => {
  const PAGE = 2

  /** A server that understands `since`: every write gets the next revision, and replies are pages of changes. */
  function revServer() {
    const s = { store: new Map<string, Task>(), revs: new Map<string, number>(), rev: 100, legacy: false }
    const save = (t: Task): void => {
      s.store.set(t.id, t)
      s.revs.set(t.id, ++s.rev)
    }
    const wipe = (rev: number): void => {
      s.store.clear()
      s.revs.clear()
      s.rev = rev
    }
    const log: { since: string | null; sent: string[]; got: string[] }[] = []
    const fake = (async (input: string, init: RequestInit) => {
      const asked = new URL(input).searchParams.get('since')
      const posted = (JSON.parse(String(init.body)) as { tasks: Task[] }).tasks
      for (const t of posted) {
        const stored = s.store.get(t.id)
        if (!stored || t.updatedAt > stored.updatedAt) save(t)
      }
      const from = Number(asked) > s.rev ? 0 : Number(asked)
      const page = [...s.revs].filter(([, r]) => r > from).sort((a, b) => a[1] - b[1]).slice(0, PAGE)
      const ids = s.legacy ? [...s.store.keys()] : [...new Set([...page.map(([id]) => id), ...posted.map((t) => t.id)])]
      log.push({ since: asked, sent: posted.map((t) => t.id), got: ids })
      const body = { tasks: ids.map((id) => s.store.get(id)), rejected: [] }
      const cursor = { rev: page.at(-1)?.[1] ?? from, more: page.length === PAGE }
      return new Response(JSON.stringify(s.legacy ? body : { ...body, ...cursor }), { status: 200 })
    }) as unknown as typeof fetch
    return { s, save, wipe, log, fake }
  }

  function setup(tasks: Task[]) {
    const server = revServer()
    const file = path.join(dir, 'since.json')
    const clock = { now: 1_000_000 }
    put(file, tasks)
    const client = createSyncClient({
      getSettings: () => ({ url: 'https://example.test', key: TEST_KEY }),
      fetch: server.fake,
      loadLocal: () => withFile(file, () => loadTasks({ includeDeleted: true })),
      mergeRemote: (remote) => withFile(file, () => mergeRemote(remote)),
      log: () => {},
      now: () => clock.now,
    })
    /** Run a cycle and return only the requests it made. */
    const cycle = async () => {
      server.log.length = 0
      expect(await client.syncNow()).toBe(true)
      return [...server.log]
    }
    return { ...server, file, clock, cycle }
  }

  const ids = (file: string): string[] => read(file).map((t) => t.id)

  it('gets nothing while nothing changes, and only the changed task when another device edits', async () => {
    const d = setup([task({ id: ID_A }), task({ id: ID_B })])
    await d.cycle()
    await d.cycle()
    expect(await d.cycle()).toEqual([{ since: '102', sent: [], got: [] }])
    d.save(task({ id: ID_B, title: 'edited on phone', updatedAt: T2 }))
    expect(await d.cycle()).toEqual([{ since: '102', sent: [], got: [ID_B] }])
    expect(read(d.file)[1].title).toBe('edited on phone')
    expect(await d.cycle()).toEqual([{ since: '103', sent: [], got: [] }])
  })

  it('fetches every page before deciding what to send', async () => {
    const d = setup([task({ id: ID_A }), task({ id: ID_B }), task({ id: ID_C, title: 'only here' })])
    const extra = [4, 5, 6].map((n) => `${n}`.repeat(8) + '-4444-4444-8444-444444444444')
    for (const id of [ID_A, ID_B, ...extra]) d.save(task({ id }))
    const requests = await d.cycle()
    expect(requests.map((r) => r.sent)).toEqual([[], [], [], [ID_C]])
    expect(ids(d.file)).toEqual([ID_A, ID_B, ID_C, ...extra])
    expect(d.s.store.get(ID_C)?.title).toBe('only here')
  })

  it('sends everything again when the server was wiped', async () => {
    const d = setup([task({ id: ID_A }), task({ id: ID_B })])
    await d.cycle()
    await d.cycle()
    d.wipe(0)
    await d.cycle()
    await d.cycle()
    expect([...d.s.store.keys()].sort()).toEqual([ID_A, ID_B])
  })

  it('heals within a day when the server was wiped and another device wrote first', async () => {
    const d = setup([task({ id: ID_A }), task({ id: ID_B })])
    await d.cycle()
    await d.cycle()
    d.wipe(5000)
    d.save(task({ id: ID_C }))
    await d.cycle()
    expect(d.s.store.has(ID_A)).toBe(false)
    d.clock.now += 24 * 60 * 60_000
    await d.cycle()
    await d.cycle()
    expect([...d.s.store.keys()].sort()).toEqual([ID_A, ID_B, ID_C])
  })

  it('brings back tasks the local file lost or rolled back', async () => {
    const d = setup([task({ id: ID_A, updatedAt: T2 }), task({ id: ID_B })])
    await d.cycle()
    await d.cycle()
    fs.rmSync(d.file)
    await d.cycle()
    expect(ids(d.file)).toEqual([ID_A, ID_B])
    put(d.file, [task({ id: ID_A, title: 'old backup', updatedAt: T1 }), task({ id: ID_B })])
    await d.cycle()
    expect(read(d.file)[0].updatedAt).toBe(T2)
  })

  it('keeps working when the server goes back to full lists', async () => {
    const d = setup([task({ id: ID_A })])
    await d.cycle()
    await d.cycle()
    d.s.legacy = true
    d.save(task({ id: ID_B }))
    await d.cycle()
    expect(ids(d.file)).toEqual([ID_A, ID_B])
    expect(await d.cycle()).toEqual([{ since: '0', sent: [], got: [ID_A, ID_B] }])
  })
})

describe('sync client behaviour', () => {
  const base = { getSettings: () => ({ url: 'https://example.test', key: TEST_KEY }), log: () => {} }

  it('goes offline on failure, keeps local data, and recovers', async () => {
    const statuses: SyncStatus[] = []
    let up = false
    const file = path.join(dir, 'd.json')
    put(file, [task()])
    const client = createSyncClient({
      ...base,
      fetch: (async () =>
        up
          ? new Response(JSON.stringify({ tasks: [task({ id: ID_B })], rejected: [] }), { status: 200 })
          : new Response('no', { status: 503 })) as typeof fetch,
      loadLocal: () => withFile(file, () => loadTasks({ includeDeleted: true })),
      mergeRemote: (r) => withFile(file, () => mergeRemote(r)),
      onStatus: (s) => statuses.push(s),
    })
    expect(await client.syncNow()).toBe(false)
    expect(statuses.at(-1)).toEqual({ state: 'offline', at: null })
    expect(read(file)).toHaveLength(1)
    up = true
    expect(await client.syncNow()).toBe(true)
    expect(statuses.at(-1)?.state).toBe('synced')
    expect(read(file)).toHaveLength(2)
  })

  it('retries a momentary local read error instead of counting a failure', async () => {
    let reads = 0
    const client = createSyncClient({
      ...base,
      fetch: (async () => new Response(JSON.stringify({ tasks: [] }), { status: 200 })) as typeof fetch,
      loadLocal: () => {
        if (reads++ === 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return []
      },
      mergeRemote: () => false,
    })
    expect(await client.syncNow()).toBe(true)
    expect(reads).toBe(2)
  })

  it('reports a 401 as rejected, then recovers once the settings carry a new key', async () => {
    const statuses: SyncStatus[] = []
    let key = 'old-key'
    const client = createSyncClient({
      ...base,
      getSettings: () => ({ url: 'https://example.test', key }),
      fetch: (async (_u: unknown, init?: RequestInit) =>
        new Headers(init?.headers).get('authorization') === `Bearer ${TEST_KEY}`
          ? new Response(JSON.stringify({ tasks: [] }), { status: 200 })
          : new Response('no', { status: 401 })) as typeof fetch,
      loadLocal: () => [],
      mergeRemote: () => false,
      onStatus: (s) => statuses.push(s),
    })
    expect(await client.syncNow()).toBe(false)
    expect(statuses.at(-1)).toEqual({ state: 'rejected', at: null })
    key = TEST_KEY
    expect(await client.syncNow()).toBe(true)
    expect(statuses.at(-1)?.state).toBe('synced')
  })

  it('stays off while there are no settings and starts once they appear', async () => {
    const statuses: SyncStatus[] = []
    let settings: { url: string; key: string } | null = null
    let calls = 0
    const client = createSyncClient({
      ...base,
      getSettings: () => settings,
      fetch: (async () => {
        calls++
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 })
      }) as typeof fetch,
      loadLocal: () => [],
      mergeRemote: () => false,
      onStatus: (s) => statuses.push(s),
    })
    expect(await client.syncNow()).toBe(false)
    expect(statuses.at(-1)).toEqual({ state: 'off' })
    expect(calls).toBe(0)
    settings = { url: 'https://example.test', key: TEST_KEY }
    expect(await client.syncNow()).toBe(true)
    expect(statuses.at(-1)?.state).toBe('synced')
  })

  it('never runs two cycles at once and follows up on a change that arrived mid-cycle', async () => {
    let active = 0
    let maxActive = 0
    let calls = 0
    const client = createSyncClient({
      ...base,
      fetch: (async () => {
        calls++
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((r) => setTimeout(r, 20))
        active--
        return new Response(JSON.stringify({ tasks: [] }), { status: 200 })
      }) as typeof fetch,
      loadLocal: () => [],
      mergeRemote: () => false,
    })
    await Promise.all([client.syncNow(), client.syncNow(), client.syncNow()])
    expect(maxActive).toBe(1)
    expect(calls).toBe(2)
  })

  it('sends the key as a bearer token with a timeout signal, and backs off after failures', async () => {
    vi.useFakeTimers()
    const seen: { auth: string | null; signal: boolean }[] = []
    const client = createSyncClient({
      ...base,
      fetch: (async (_u: unknown, init?: RequestInit) => {
        seen.push({ auth: new Headers(init?.headers).get('authorization'), signal: !!init?.signal })
        throw new Error('network down')
      }) as typeof fetch,
      loadLocal: () => [],
      mergeRemote: () => false,
      intervalMs: 1000,
      backoffMs: [5000, 10_000],
    })
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toEqual({ auth: `Bearer ${TEST_KEY}`, signal: true })
    await vi.advanceTimersByTimeAsync(4999)
    expect(seen).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(9999)
    expect(seen).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toHaveLength(3)
    client.stop()
  })

  it('syncs on a local change after the debounce, but not for its own merge write', async () => {
    vi.useFakeTimers()
    let calls = 0
    let stamp: string | null = 'before'
    const client = createSyncClient({
      ...base,
      fetch: (async () => {
        calls++
        return new Response(JSON.stringify({ tasks: [task()] }), { status: 200 })
      }) as typeof fetch,
      loadLocal: () => [],
      mergeRemote: () => {
        stamp = 'after-merge'
        return true
      },
      fileStamp: () => stamp,
      intervalMs: 60_000,
      debounceMs: 100,
    })
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    client.onLocalChange() // the watcher noticing our own write
    await vi.advanceTimersByTimeAsync(500)
    expect(calls).toBe(1)
    stamp = 'edited-by-user'
    client.onLocalChange()
    client.onLocalChange()
    await vi.advanceTimersByTimeAsync(99)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(2)
    client.stop()
  })

  it('tells its own merge from an edit made while the same cycle is still sending', async () => {
    vi.useFakeTimers()
    let calls = 0
    let stamp = 'before'
    let finishPush = (): void => {}
    const client = createSyncClient({
      ...base,
      fetch: (async () => {
        calls++
        if (calls === 2) await new Promise<void>((r) => (finishPush = r))
        return new Response(JSON.stringify({ tasks: calls === 1 ? [task({ id: ID_B })] : [] }), { status: 200 })
      }) as typeof fetch,
      loadLocal: () => (calls < 2 ? [task()] : []),
      mergeRemote: (remote) => {
        if (remote.length > 0) stamp = 'after-merge'
        return remote.length > 0
      },
      fileStamp: () => stamp,
      intervalMs: 60_000,
      debounceMs: 100,
    })
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2) // the pull merged, the push is in flight
    client.onLocalChange() // the watcher noticing our own write
    await vi.advanceTimersByTimeAsync(500)
    stamp = 'edited-by-user'
    finishPush()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(2)
    client.onLocalChange()
    await vi.advanceTimersByTimeAsync(100)
    expect(calls).toBe(3)
    client.stop()
  })

  describe('panel open and closed', () => {
    function counting(ok = true): { client: SyncClient; calls: () => number } {
      let n = 0
      const client = createSyncClient({
        ...base,
        fetch: (async () => {
          n++
          if (!ok) throw new Error('network down')
          return new Response(JSON.stringify({ tasks: [] }), { status: 200 })
        }) as typeof fetch,
        loadLocal: () => [],
        mergeRemote: () => false,
        intervalMs: 60_000,
        openIntervalMs: 5000,
        backoffMs: [30_000],
      })
      return { client, calls: () => n }
    }

    it('syncs at once on open, then on the fast interval; closed, on the slow one', async () => {
      vi.useFakeTimers()
      const { client, calls } = counting()
      client.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(calls()).toBe(1)
      client.setActive(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls()).toBe(2)
      await vi.advanceTimersByTimeAsync(5000)
      expect(calls()).toBe(3)
      await vi.advanceTimersByTimeAsync(5000)
      expect(calls()).toBe(4)
      client.setActive(false)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(calls()).toBe(4)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls()).toBe(5)
      client.stop()
    })

    it('adds no requests for repeated opens or an open during a cycle', async () => {
      vi.useFakeTimers()
      const { client, calls } = counting()
      client.start() // first cycle still in flight
      client.setActive(true)
      client.setActive(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls()).toBe(1)
      client.setActive(true)
      await vi.advanceTimersByTimeAsync(4999)
      expect(calls()).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls()).toBe(2)
      client.stop()
    })

    it('still backs off while open when requests fail', async () => {
      vi.useFakeTimers()
      const { client, calls } = counting(false)
      client.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(calls()).toBe(1)
      // Opening during the backoff sends nothing extra; the retry stays at 30 s.
      client.setActive(true)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(calls()).toBe(1)
      // Closing during the backoff keeps the retry where it was too.
      client.setActive(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls()).toBe(2)
      client.stop()
    })
  })
})
