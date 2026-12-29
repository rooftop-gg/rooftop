import { expect, test } from 'bun:test'
import { REPORT_WHYS, reportWhyOf } from './protocol'

test('the reasons of the iPhone apps already installed are taken, and never offered', () => {
  expect(reportWhyOf('harassment')).toBe('hate')
  expect(reportWhyOf('abuse')).toBe('other')
  for (const why of REPORT_WHYS) expect(reportWhyOf(why)).toBe(why)
  for (const none of ['boring', '', 'constructor', undefined, null, 1, {}]) expect(reportWhyOf(none)).toBeNull()
  expect(REPORT_WHYS).toEqual(['child', 'hate', 'sexual', 'violence', 'spam', 'other'])
})
