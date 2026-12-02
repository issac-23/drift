// The four task operations the renderer may ask main for: one entry per operation, with its IPC
// channel and a zod schema for the argument tuple main receives. The preload builds its methods
// from this table and main registers its handlers from it. No Electron or Node imports: the
// preload and the renderer types use it. The schemas check shape and limits only; the store
// still trims and validates titles and has the final say.
import { z } from 'zod'
import { MAX_TITLE_LENGTH } from './config'
import { CATEGORIES, STATUSES } from './types'
import { TASK_CHANNELS } from './task-channels'

const id = z.string().min(1).max(100)
const category = z.enum(CATEGORIES)
const status = z.enum(STATUSES)
// Never stricter than the store's cleanTitle, which also collapses line breaks before measuring.
const title = z.string().trim().max(MAX_TITLE_LENGTH)

const patch = z
  .strictObject({ title: title.optional(), category: category.optional() })
  .refine((p) => p.title !== undefined || p.category !== undefined, 'empty update')

export const TASK_OPS = {
  addTask: { channel: TASK_CHANNELS.addTask, args: z.tuple([z.strictObject({ title, category })]) },
  setStatus: { channel: TASK_CHANNELS.setStatus, args: z.tuple([id, status]) },
  updateTask: { channel: TASK_CHANNELS.updateTask, args: z.tuple([id, patch]) },
  deleteTask: { channel: TASK_CHANNELS.deleteTask, args: z.tuple([id]) },
} as const satisfies Record<keyof typeof TASK_CHANNELS, { channel: string; args: z.ZodType }>

export type TaskOpName = keyof typeof TASK_OPS
type Args<K extends TaskOpName> = (typeof TASK_OPS)[K]['args']

/** The window.drift methods for the task operations. */
export type TaskOpMethods = { [K in TaskOpName]: (...args: z.input<Args<K>>) => Promise<void> }

/** The store functions behind each operation; null or false means the task was not found. */
export type TaskOpHandlers = { [K in TaskOpName]: (...args: z.output<Args<K>>) => unknown }

/** Validate the raw IPC arguments for one operation and run it. Throws on bad input or a missing task. */
export function runTaskOp(name: TaskOpName, raw: unknown[], handlers: TaskOpHandlers): void {
  const parsed = TASK_OPS[name].args.safeParse(raw)
  if (!parsed.success) throw new Error(`invalid ${name}`)
  const result = (handlers[name] as (...args: unknown[]) => unknown)(...parsed.data)
  if (result === null || result === false) throw new Error('task not found')
}
