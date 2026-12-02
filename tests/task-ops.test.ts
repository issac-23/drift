import { describe, expect, it, vi } from 'vitest'
import { MAX_TITLE_LENGTH } from '../src/shared/config'
import { runTaskOp, TASK_OPS } from '../src/shared/task-ops'
import type { TaskOpHandlers } from '../src/shared/task-ops'

const ok = (name: keyof typeof TASK_OPS, args: unknown[]): boolean => TASK_OPS[name].args.safeParse(args).success
const long = 'x'.repeat(MAX_TITLE_LENGTH + 1)

describe('task-op schemas', () => {
  it('addTask', () => {
    expect(ok('addTask', [{ title: 'buy milk', category: 'life' }])).toBe(true)
    expect(ok('addTask', [{ title: 'buy milk', category: 'nope' }])).toBe(false)
    expect(ok('addTask', [{ title: 'buy milk', category: 'life', status: 'completed' }])).toBe(false)
    expect(ok('addTask', [{ title: long, category: 'life' }])).toBe(false)
    expect(ok('addTask', [{ title: 42, category: 'life' }])).toBe(false)
    expect(ok('addTask', [null])).toBe(false)
    expect(ok('addTask', [])).toBe(false)
  })

  it('setStatus', () => {
    expect(ok('setStatus', ['a', 'completed'])).toBe(true)
    expect(ok('setStatus', ['a', 'done'])).toBe(false)
    expect(ok('setStatus', ['', 'todo'])).toBe(false)
    expect(ok('setStatus', ['x'.repeat(101), 'todo'])).toBe(false)
    expect(ok('setStatus', [1, 'todo'])).toBe(false)
    expect(ok('setStatus', ['a', 'todo', 'extra'])).toBe(false)
  })

  it('updateTask', () => {
    expect(ok('updateTask', ['a', { title: 'renamed' }])).toBe(true)
    expect(ok('updateTask', ['a', { category: 'work' }])).toBe(true)
    expect(ok('updateTask', ['a', { title: 'renamed', category: 'work' }])).toBe(true)
    // Padding around a full-length title is trimmed before the limit, as the store does.
    expect(ok('updateTask', ['a', { title: ` ${'x'.repeat(MAX_TITLE_LENGTH)} ` }])).toBe(true)
    expect(ok('updateTask', ['a', {}])).toBe(false)
    expect(ok('updateTask', ['a', { status: 'completed' }])).toBe(false)
    expect(ok('updateTask', ['a', { title: 'ok', deletedAt: null }])).toBe(false)
    expect(ok('updateTask', ['a', { category: 'nope' }])).toBe(false)
    expect(ok('updateTask', ['a', { title: long }])).toBe(false)
    expect(ok('updateTask', ['a', { title: 7 }])).toBe(false)
    expect(ok('updateTask', ['a', ['title']])).toBe(false)
  })

  it('deleteTask', () => {
    expect(ok('deleteTask', ['a'])).toBe(true)
    expect(ok('deleteTask', [''])).toBe(false)
    expect(ok('deleteTask', [{}])).toBe(false)
  })

  it('every channel is distinct', () => {
    const channels = Object.values(TASK_OPS).map((op) => op.channel)
    expect(new Set(channels).size).toBe(channels.length)
  })
})

describe('runTaskOp', () => {
  const handlers = (result: unknown): TaskOpHandlers => ({
    addTask: vi.fn(() => result),
    setStatus: vi.fn(() => result),
    updateTask: vi.fn(() => result),
    deleteTask: vi.fn(() => result),
  })

  it('passes the validated arguments to the store function', () => {
    const h = handlers({})
    runTaskOp('updateTask', ['a', { title: '  renamed ' }], h)
    expect(h.updateTask).toHaveBeenCalledWith('a', { title: 'renamed' })
  })

  it('reports a missing task the same way for every operation', () => {
    expect(() => runTaskOp('setStatus', ['a', 'todo'], handlers(null))).toThrow('task not found')
    expect(() => runTaskOp('updateTask', ['a', { category: 'work' }], handlers(null))).toThrow('task not found')
    expect(() => runTaskOp('deleteTask', ['a'], handlers(false))).toThrow('task not found')
  })

  it('rejects bad input without calling the store', () => {
    const h = handlers({})
    expect(() => runTaskOp('deleteTask', [''], h)).toThrow('invalid deleteTask')
    expect(h.deleteTask).not.toHaveBeenCalled()
  })
})
