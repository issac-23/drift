export interface LoginItemSaved {
  loginItemRegistered?: boolean
  loginItemPath?: string
}

export interface LoginItemPlan {
  /** Path whose login item must be removed (a previous build), if any. */
  remove?: string
  /** Register exePath as the login item. */
  register: boolean
  /** Only the saved path needs backfilling; no OS call. */
  backfillPath: boolean
}

// Register once only (re-registering would undo the user turning it off in Task Manager);
// register again, and drop the old path's entry, only when the exe has moved.
export function planLoginItem(saved: LoginItemSaved, exePath: string): LoginItemPlan {
  const registeredHere = saved.loginItemPath ? saved.loginItemPath === exePath : !!saved.loginItemRegistered
  if (!saved.loginItemRegistered || !registeredHere) {
    const old = saved.loginItemPath
    return { remove: old && old !== exePath ? old : undefined, register: true, backfillPath: false }
  }
  return { register: false, backfillPath: !saved.loginItemPath }
}
