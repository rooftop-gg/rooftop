import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CODE_LENGTH, emailFits, nextCode, normalizeEmail, PSEUDO_MAX, pseudoFits } from './sign-in'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

describe('the code', () => {
  test('digits alone are kept, six at most, however they are pasted', () => {
    expect(nextCode('', '4', false)).toBe('4')
    expect(nextCode('4', '4a', false)).toBe('4')
    expect(nextCode('', '482 913', false)).toBe('482913')
    expect(nextCode('', '482-913', false)).toBe('482913')
    expect(nextCode('482913', '4829137', false)).toBe('482913')
  })
  test('after a refusal, the next digit starts a new code and a pasted one takes its place', () => {
    expect(nextCode('482913', '4829137', true)).toBe('7')
    expect(nextCode('482913', '482913123456', true)).toBe('123456')
    expect(nextCode('482913', '123456', true)).toBe('123456')
    expect(nextCode('482913', '48291', true)).toBe('48291')
  })
})

describe('the email', () => {
  test('normalizes IME fullwidth punctuation, spaces around @, and trailing dots before validation', () => {
    expect(normalizeEmail('  User＠Gmail．com. ')).toBe('user@gmail.com')
    expect(normalizeEmail('user @outlook.fr')).toBe('user@outlook.fr')
    expect(emailFits('user＠gmail．com.')).toBe(true)
    expect(emailFits('user@gmail')).toBe(false)
    expect(emailFits('user@.com')).toBe(false)
    expect(emailFits('not-an-email')).toBe(false)
  })
})

describe('the name', () => {
  test('is as long as the server takes, accepts Unicode letters, blocks mixed-script homoglyphs, and every app says so', () => {
    const rule = /PSEUDO_RE = \/\^\[\\p\{L\}\\p\{N\}\]\[\\p\{L\}\\p\{N\}_\.-]\{2,(\d+)\}\$\/u/.exec(read('server/account/service.ts'))
    expect(Number(rule?.[1]) + 1).toBe(PSEUDO_MAX)
    for (const yes of ['Mia', 'mia_01', 'Zoé', 'タロウ', 'Kenta_健太', '민수01', 'أحمد', 'Иван', 'a'.repeat(PSEUDO_MAX)]) {
      expect(pseudoFits(yes)).toBe(true)
    }
    for (const no of ['Mi', '_mia', 'mia b', 'Аyk', 'Ρooftop', 'a\u200Bbc', 'a'.repeat(PSEUDO_MAX + 1)]) {
      expect(pseudoFits(no)).toBe(false)
    }
    const apps = {
      desktop: 'clients/desktop/src/ui/app/sign_in.rs',
      ios: 'clients/ios/App/RooftopApp/Sources/RooftopApp/State/SignInFlow.swift',
      android: 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/SignInFlow.kt',
    }
    for (const [app, file] of Object.entries(apps)) expect([app, new RegExp(`PSEUDO_MAX\\b[^=]*= ${PSEUDO_MAX}\\b|pseudoMax = ${PSEUDO_MAX}\\b`).test(read(file))]).toEqual([app, true])
    expect(read('clients/desktop/src/ui/door.rs')).not.toMatch(/\b24 (?:caractères|characters)/)
  })
})

test('a code is six digits', () => { expect(CODE_LENGTH).toBe(6) })

test('the phones know the same slips in an address as the web', () => {
  const pairs = (text: string): string[] => [...text.matchAll(/['"]([\w.-]+\.[\w.]+)['"](?:: | to )['"]([\w.-]+)['"]/g)].map((m) => `${m[1]} ${m[2]}`)
  const web = pairs(read('shared/email-typo.ts'))
  expect(web.length).toBeGreaterThan(50)
  expect(pairs(read('clients/ios/App/RooftopApp/Sources/RooftopApp/State/SignInFlow.swift'))).toEqual(web)
  expect(pairs(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/SignInFlow.kt'))).toEqual(web)
})
