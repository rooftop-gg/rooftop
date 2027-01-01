import { expect, test } from 'bun:test'
import { UPLOAD_LIMIT_DEFAULT_MB, UPLOAD_MAX } from '../../shared/protocol'
import { UPLOAD_WINDOW_10M_MS, UPLOAD_WINDOW_24H_MS, UploadQuotaTracker } from './upload-quota'

test('a file at the announced limit is accepted, twice a day, and never past the 30-day budget', () => {
  expect(UPLOAD_LIMIT_DEFAULT_MB * 1024 * 1024).toBe(UPLOAD_MAX)
  let now = 1_000_000
  const quota = new UploadQuotaTracker({ now: () => now })
  const send = (): boolean => {
    const got = quota.reserve('ana', UPLOAD_MAX)
    if (got.ok) got.lease.commit(UPLOAD_MAX)
    return got.ok
  }

  expect(send()).toBe(true)
  expect(send()).toBe(false) // one at a time in ten minutes
  now += UPLOAD_WINDOW_10M_MS + 1
  expect(send()).toBe(true)
  now += UPLOAD_WINDOW_10M_MS + 1
  expect(send()).toBe(false) // the day is full

  let sent = 2
  for (let day = 1; day < 20; day += 1) {
    now += UPLOAD_WINDOW_24H_MS + 1
    if (send()) sent += 1
  }
  expect(sent).toBe(Math.floor((10 * 1024 * 1024 * 1024) / UPLOAD_MAX))
})
