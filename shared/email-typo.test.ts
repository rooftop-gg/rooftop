import { describe, expect, test } from 'bun:test'
import { suggestEmailTypo, webmailHintFor } from './email-typo'

describe('email-typo & webmailHintFor', () => {
  test('catches common provider typos cleanly', () => {
    expect(suggestEmailTypo('Alex@gmial.com')).toBe('alex@gmail.com')
    expect(suggestEmailTypo('bob@gamil.com')).toBe('bob@gmail.com')
    expect(suggestEmailTypo('user@gmail.fr')).toBe('user@gmail.com')
    expect(suggestEmailTypo('user@outlok.com')).toBe('user@outlook.com')
    expect(suggestEmailTypo('user@hotmial.fr')).toBe('user@hotmail.fr')
    expect(suggestEmailTypo('user@iclod.com')).toBe('user@icloud.com')
    expect(suggestEmailTypo('user@yahoo.co.j')).toBe('user@yahoo.co.jp')
    expect(suggestEmailTypo('user@qq.con')).toBe('user@qq.com')
  })

  test('does not false-positive on valid major or custom domains', () => {
    expect(suggestEmailTypo('alex@gmail.com')).toBeNull()
    expect(suggestEmailTypo('alex@mail.com')).toBeNull()
    expect(suggestEmailTypo('alex@ymail.com')).toBeNull()
    expect(suggestEmailTypo('alex@email.com')).toBeNull()
    expect(suggestEmailTypo('alex@gmx.com')).toBeNull()
    expect(suggestEmailTypo('alex@mail.ru')).toBeNull()
    expect(suggestEmailTypo('alex@outlook.kr')).toBeNull()
    expect(suggestEmailTypo('alex@yahoo.fi')).toBeNull()
    expect(suggestEmailTypo('alex@outlook.jp')).toBeNull()
    expect(suggestEmailTypo('alex@naver.com')).toBeNull()
    expect(suggestEmailTypo('alex@qq.com')).toBeNull()
    expect(suggestEmailTypo('alex@rooftop.gg')).toBeNull()
    expect(suggestEmailTypo('alex@company.io')).toBeNull()
    expect(suggestEmailTypo('not-an-email')).toBeNull()
  })

  test('returns direct webmail links for known providers', () => {
    expect(webmailHintFor('a@gmail.com')?.name).toBe('Gmail')
    expect(webmailHintFor('a@outlook.jp')?.name).toBe('Outlook')
    expect(webmailHintFor('a@proton.me')?.name).toBe('Proton Mail')
    expect(webmailHintFor('a@qq.com')?.name).toBe('QQ Mail')
    expect(webmailHintFor('a@custom.org')).toBeNull()
  })
})
