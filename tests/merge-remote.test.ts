import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadTasks, mergeRemote } from '../src/shared/store'
import type { Task } from '../src/shared/types'

let dir: string
let file: string
const savedEnv = process.env.DRIFT_DATA_FILE

const T1 = '2026-01-01T10:00:00.000Z'
const T2 = '2026-01-01T11:00:00.000Z'
const T3 = '2026-01-01T12:00:00.000Z'

function task(over: Partial<Task> = {}): Task {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'local',
    category: 'work',
    status: 'todo',
    createdAt: T1,
    updatedAt: T2,
    deletedAt: null,
    ...over,
  }
}

const put = (tasks: unknown[]): void =>
  fs.writeFileSync(file, JSON.stringify({ version: 1, tasks }, null, 2), 'utf8')

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-merge-'))
  file = path.join(dir, 'tasks.json')
  process.env.DRIFT_DATA_FILE = file
})

afterEach(() => {
  if (savedEnv === undefined) delete process.env.DRIFT_DATA_FILE
  else process.env.DRIFT_DATA_FILE = savedEnv
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('mergeRemote', () => {
  it('adds a task the local file does not have', () => {
    expect(mergeRemote([task()])).toBe(true)
    expect(loadTasks()).toEqual([task()])
  })

  it('takes the remote copy when it is strictly newer', () => {
    put([task()])
    expect(mergeRemote([task({ title: 'remote', updatedAt: T3 })])).toBe(true)
    expect(loadTasks()[0]).toMatchObject({ title: 'remote', updatedAt: T3 })
  })

  it('keeps the local copy on a tie and when remote is older', () => {
    put([task()])
    expect(mergeRemote([task({ title: 'tie' }), task({ title: 'older', updatedAt: T1 })])).toBe(false)
    expect(loadTasks()[0].title).toBe('local')
  })

  it('propagates a remote delete, and a newer local edit survives an older delete', () => {
    put([task()])
    expect(mergeRemote([task({ updatedAt: T3, deletedAt: T3 })])).toBe(true)
    expect(loadTasks()).toEqual([])
    expect(loadTasks({ includeDeleted: true })[0].deletedAt).toBe(T3)

    put([task({ title: 'edited later', updatedAt: T3 })])
    expect(mergeRemote([task({ updatedAt: T2, deletedAt: T2 })])).toBe(false)
    expect(loadTasks()[0].title).toBe('edited later')
  })

  it('keeps invalid local entries exactly as they are, and skips invalid remote ones', () => {
    const junk = { id: 5, title: ['not a task'] }
    put([junk, task()])
    const other = task({ id: '22222222-2222-4222-8222-222222222222', title: 'new' })
    expect(mergeRemote([other, { id: 'x' }, null, 'nope'])).toBe(true)
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')).tasks
    expect(onDisk).toHaveLength(3)
    expect(onDisk).toContainEqual(junk)
    expect(loadTasks().map((t) => t.title).sort()).toEqual(['local', 'new'])
  })

  it('does not add a remote copy of an id that an invalid local entry already holds', () => {
    const damaged = { id: task().id, title: 'x', category: 'nope' }
    put([damaged])
    expect(mergeRemote([task({ title: 'remote' })])).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).tasks).toEqual([damaged])
  })

  it('does not write the file when nothing changes', () => {
    put([task()])
    const old = new Date('2020-01-01T00:00:00Z')
    fs.utimesSync(file, old, old)
    const before = fs.readFileSync(file, 'utf8')
    expect(mergeRemote([task(), task({ updatedAt: T1 }), { bad: true }])).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    expect(fs.statSync(file).mtimeMs).toBe(old.getTime())
  })

  it('does not create the file when the remote list is empty', () => {
    expect(mergeRemote([])).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  })
})
