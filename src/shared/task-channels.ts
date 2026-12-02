// IPC channel of each task operation. Kept free of zod so the sandboxed preload can import it;
// task-ops.ts keys its schemas off this, so the two can't drift.
export const TASK_CHANNELS = {
  addTask: 'tasks:add',
  setStatus: 'tasks:set-status',
  updateTask: 'tasks:update',
  deleteTask: 'tasks:delete',
} as const
