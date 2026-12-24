import { describe, expect, it } from 'vitest'
import { planLoginItem } from '../src/shared/login-item'

const exe = 'C:\\Apps\\drift-new.exe'
const old = 'C:\\Apps\\drift-old.exe'

describe('planLoginItem', () => {
  it('does nothing when already registered for this path', () => {
    expect(planLoginItem({ loginItemRegistered: true, loginItemPath: exe }, exe)).toEqual({ register: false, backfillPath: false })
  })

  it('removes the old entry and registers the new one when the path changed', () => {
    expect(planLoginItem({ loginItemRegistered: true, loginItemPath: old }, exe)).toMatchObject({ remove: old, register: true })
  })

  it('registers a first run without removing anything', () => {
    expect(planLoginItem({}, exe)).toMatchObject({ remove: undefined, register: true })
  })

  it('does not re-register a user-removed item (registered flag set, same path)', () => {
    expect(planLoginItem({ loginItemRegistered: true, loginItemPath: exe }, exe).register).toBe(false)
  })

  it('backfills the path for legacy settings without registering', () => {
    expect(planLoginItem({ loginItemRegistered: true }, exe)).toEqual({ register: false, backfillPath: true })
  })
})
