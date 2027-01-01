import { describe, expect, test } from 'bun:test'
import { clearPendingOtp, loadPendingOtp, PENDING_OTP_KEY, PENDING_OTP_TTL_MS, savePendingOtp, type StorageLike } from './pending-otp'

function memStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v) },
    removeItem: (k) => { data.delete(k) },
  }
}

describe('pending OTP reload persistence', () => {
  test('saves and restores a fresh OTP step across tab reload', () => {
    const store = memStorage()
    const t0 = 1_800_000_000_000
    savePendingOtp(store, { email: '  Mia@Example.COM ', sentAt: t0, cooldownUntil: t0 + 30_000 })
    expect(loadPendingOtp(store, t0 + 15_000)).toEqual({
      email: 'mia@example.com',
      sentAt: t0,
      cooldownUntil: t0 + 30_000,
    })
  })

  test('expires and prunes pending OTP after 10 minutes', () => {
    const store = memStorage()
    const t0 = 1_800_000_000_000
    savePendingOtp(store, { email: 'mia@example.com', sentAt: t0, cooldownUntil: t0 + 30_000 })
    expect(loadPendingOtp(store, t0 + PENDING_OTP_TTL_MS)).toBeNull()
    expect(store.data.has(PENDING_OTP_KEY)).toBe(false)
  })

  test('never saves or restores in Streamer Mode and survives corrupt JSON', () => {
    const store = memStorage()
    const t0 = 1_800_000_000_000
    savePendingOtp(store, { email: 'mia@example.com', sentAt: t0, cooldownUntil: t0 + 30_000 }, true)
    expect(store.data.has(PENDING_OTP_KEY)).toBe(false)

    savePendingOtp(store, { email: 'mia@example.com', sentAt: t0, cooldownUntil: t0 + 30_000 }, false)
    expect(loadPendingOtp(store, t0 + 1000, true)).toBeNull()

    store.setItem(PENDING_OTP_KEY, '{corrupt')
    expect(loadPendingOtp(store, t0 + 1000)).toBeNull()
    expect(store.data.has(PENDING_OTP_KEY)).toBe(false)

    savePendingOtp(store, { email: 'mia@example.com', sentAt: t0, cooldownUntil: t0 + 30_000 })
    clearPendingOtp(store)
    expect(loadPendingOtp(store, t0 + 1000)).toBeNull()
  })
})
