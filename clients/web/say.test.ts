import { describe, expect, test } from 'bun:test'
import { makeSay, sayTable } from './say'

const say = makeSay({
  'Copy link': 'Copiar enlace',
  'Invite to {0}': 'Invitar a {0}',
  '{0} of {1} online': '{1} en total, {0} en línea',
  '{0}': 'nada',
  '{0}s': '{0} s',
  'Show more · {0} lines': 'Ver más · {0} líneas',
})

describe('another language', () => {
  test('a text the file gives', () => {
    expect(say('Copy link')).toBe('Copiar enlace')
  })
  test('a text the file does not give stays in English', () => {
    expect(say('Leave')).toBe('Leave')
  })
  test('a text made with values keeps its values, in their holes', () => {
    expect(say('Invite to Lobby')).toBe('Invitar a Lobby')
    expect(say('3 of 12 online')).toBe('12 en total, 3 en línea')
    expect(say('Show more · 40 lines')).toBe('Ver más · 40 líneas')
  })
  test('a hole alone never stands for a text', () => {
    expect(say('Lobby')).toBe('Lobby')
    expect(say('Friends')).toBe('Friends')
  })
  test('Object.prototype keys stay strings and never return functions', () => {
    expect(say('toString')).toBe('toString')
    expect(say('constructor')).toBe('constructor')
    expect(say('valueOf')).toBe('valueOf')
  })
  test('a table: texts, functions and inner tables', () => {
    const table = sayTable({ copy: 'Copy link', invite: (room: string) => `Invite to ${room}`, inner: { leave: 'Leave' }, count: () => 3 }, say)
    expect(table.copy).toBe('Copiar enlace')
    expect(table.invite('Lobby')).toBe('Invitar a Lobby')
    expect(table.inner.leave).toBe('Leave')
    expect(table.count()).toBe(3)
  })
})
