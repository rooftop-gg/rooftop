import { expect, test } from 'bun:test'

// words.ts reads the page as it opens: a page reading English, put back once it has.
const page = globalThis as Record<string, unknown>
const before = { document: page.document, localStorage: page.localStorage }
const had = { document: 'document' in page, localStorage: 'localStorage' in page }
Object.assign(page, { document: { documentElement: {} }, localStorage: { getItem: () => 'en', setItem: () => {} } })
const { uploadErrorReason } = await import('./upload-reason')
const { t } = await import('../../words')
for (const name of ['document', 'localStorage'] as const) {
  if (had[name]) page[name] = before[name]
  else delete page[name]
}

const refusal = (status: number, code?: string, message = 'raw words of the server', max?: number) =>
  Object.assign(new Error(message), { status, code, ...(max !== undefined ? { max } : {}) })

test('each refusal has its own words: the file, or us', () => {
  const said: [unknown, string][] = [
    [refusal(503, 'scan_unavailable'), t.scanUnavailable],
    [refusal(503, undefined, 'antivirus unavailable'), t.scanUnavailable],
    [refusal(503, undefined, 'server busy, retry shortly'), t.fileUploadFailed],
    [refusal(503), t.fileUploadFailed],
    [refusal(422, 'malware'), t.fileMalware],
    [refusal(422, 'active_content'), t.fileActive],
    [refusal(422, 'archive_threat'), t.fileLocked],
    [refusal(422, 'later_code'), t.fileBlocked],
    [refusal(415, 'file_type_unsupported'), t.badFile],
    [refusal(413, 'file_too_large'), t.fileTooBig(1100)],
    [refusal(413, 'file_too_large', 'raw', 25 * 1024 * 1024), t.fileTooBig(25)],
    [refusal(413, 'file_too_large', 'raw', 100 * 1024 * 1024), t.fileTooBig(100)],
    [new Error('network error'), t.fileUploadFailed],
  ]
  for (const [error, words] of said) {
    expect(uploadErrorReason(error)).toBe(words)
    expect(words).not.toMatch(/antivirus|clamd|ECONN|raw words|\b[45]\d\d\b(?!\s*(?:MB|Mo))/i)
  }
  // Our outage never says the picture is at fault.
  expect(uploadErrorReason(refusal(503, 'scan_unavailable'), true)).toBe(t.scanUnavailable)
  expect(uploadErrorReason(new Error('not an image'), true)).toBe(t.badPicture)
})
