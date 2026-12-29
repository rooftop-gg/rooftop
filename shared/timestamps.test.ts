import { describe, expect, test } from 'bun:test'
import { formatTimestamp, formatTimestampTooltip, hasTimestamp, parseTimestamps } from './timestamps'
import { FILES_MAX, FILE_ALT_MAX, cleanFileAlt, cleanFileMeta, isSpoilerFileName } from './protocol'

describe('dynamic timestamps (<t:UNIX[:STYLE]>)', () => {
  test('detects and parses valid tokens with default and explicit styles', () => {
    expect(hasTimestamp('hello world')).toBe(false)
    expect(hasTimestamp('RDV <t:1735689600:R>')).toBe(true)

    const tokens = parseTimestamps('Start <t:1735689600:t>, full <t:1735689600:F>, default <t:1735689600>, bad <t:abc:R> and <t:1735689600:X>')
    expect(tokens.length).toBe(3)
    expect(tokens[0]).toMatchObject({ unix: 1735689600, style: 't' })
    expect(tokens[1]).toMatchObject({ unix: 1735689600, style: 'F' })
    expect(tokens[2]).toMatchObject({ unix: 1735689600, style: 'f' })
  })

  test('formats relative timestamps in FR and EN', () => {
    const now = 1_735_689_600_000 // 2025-01-01T00:00:00Z
    expect(formatTimestamp(1735689600, 'R', 'fr', now)).toBe("à l'instant")
    expect(formatTimestamp(1735689600, 'R', 'en', now)).toBe('just now')
    expect(formatTimestamp(1735689600 + 7200, 'R', 'fr', now)).toContain('2')
    expect(formatTimestamp(1735689600 - 180, 'R', 'en', now)).toContain('3')
  })

  test('formats absolute styles deterministically in UTC', () => {
    const unix = 1735689600 // 2025-01-01 00:00:00 UTC
    expect(formatTimestamp(unix, 'd', 'fr', 0, 'UTC')).toBe('01/01/2025')
    expect(formatTimestamp(unix, 't', 'fr', 0, 'UTC')).toBe('00:00')
    expect(formatTimestamp(unix, 'T', 'fr', 0, 'UTC')).toBe('00:00:00')
    expect(formatTimestamp(unix, 'D', 'en', 0, 'UTC')).toContain('2025')
    expect(formatTimestampTooltip(unix, 'en', 'UTC')).toContain('2025')
    expect(formatTimestampTooltip(unix, 'fr', 'UTC')).toContain('2025')
  })
})

describe('attachment spoiler/alt protocol validation', () => {
  test('FILES_MAX is raised to 10', () => {
    expect(FILES_MAX).toBe(10)
  })

  test('isSpoilerFileName detects SPOILER_ prefix', () => {
    expect(isSpoilerFileName('SPOILER_boss.png')).toBe(true)
    expect(isSpoilerFileName('SPOILER_clip.mp4')).toBe(true)
    expect(isSpoilerFileName('spoiler_boss.png')).toBe(false)
    expect(isSpoilerFileName('normal.png')).toBe(false)
    expect(isSpoilerFileName(undefined)).toBe(false)
  })

  test('cleanFileAlt and cleanFileMeta sanitize control chars and clamp length', () => {
    expect(cleanFileAlt('  A   cute\ncat\tphoto  ')).toBe('A cute cat photo')
    expect(cleanFileAlt('   ')).toBeUndefined()
    expect(cleanFileAlt('a'.repeat(FILE_ALT_MAX + 50))?.length).toBe(FILE_ALT_MAX)
    expect(cleanFileMeta({
      abc123: { spoiler: true, alt: '  hidden boss  ' },
      empty: { spoiler: false, alt: '   ' },
    })).toEqual({
      abc123: { spoiler: true, alt: 'hidden boss' },
    })
  })
})
