import { describe, expect, test } from 'bun:test'
import { actionFor, chordOf, labelChord, modOf, rebind, split, writes } from './hotkeys'

const none = { ctrl: false, shift: false, alt: false, meta: false }

describe('mic and headset shortcuts', () => {
  test('a chord is written in one order, whatever the order the keys went down', () => {
    expect(chordOf('KeyM', { ...none, shift: true, ctrl: true })).toBe('Ctrl+Shift+KeyM')
    expect(chordOf('F5', none)).toBe('F5')
    expect(chordOf('Mouse4', { ...none, alt: true })).toBe('Alt+Mouse4')
  })

  test('a modifier alone is its own key, not a chord with itself', () => {
    expect(modOf('ShiftRight')).toBe('Shift')
    expect(modOf('ControlLeft')).toBe('Ctrl')
    expect(modOf('KeyA')).toBeNull()
    expect(chordOf('ControlRight', { ...none, ctrl: true })).toBe('ControlRight')
    expect(chordOf('AltLeft', { ...none, ctrl: true, alt: true })).toBe('Ctrl+AltLeft')
  })

  test('a chord splits back into its key and its modifiers', () => {
    expect(split('Ctrl+Shift+KeyM')).toEqual({ code: 'KeyM', mods: ['Ctrl', 'Shift'] })
    expect(split('F5')).toEqual({ code: 'F5', mods: [] })
  })

  test('only the exact chord switches: Ctrl+M is not M, nor Ctrl+Shift+M', () => {
    const keys = { mute: { code: 'Ctrl+KeyM', label: 'Ctrl + M' }, deafen: { code: 'F6', label: 'F6' } }
    expect(actionFor(keys, chordOf('KeyM', { ...none, ctrl: true }))).toBe('mute')
    expect(actionFor(keys, chordOf('KeyM', none))).toBeNull()
    expect(actionFor(keys, chordOf('KeyM', { ...none, ctrl: true, shift: true }))).toBeNull()
    expect(actionFor(keys, 'F6')).toBe('deafen')
  })

  test('a chord that types a letter is left to the text field, one with Ctrl or a function key is not', () => {
    expect(writes('KeyM')).toBe(true)
    expect(writes('Shift+KeyM')).toBe(true)
    expect(writes('Digit1')).toBe(true)
    expect(writes('Ctrl+KeyM')).toBe(false)
    expect(writes('F5')).toBe(false)
    expect(writes('Mouse4')).toBe(false)
  })

  test('the newest choice takes a chord from the other switch', () => {
    const keys = { mute: { code: 'F5', label: 'F5' }, deafen: { code: 'F6', label: 'F6' } }
    expect(rebind(keys, 'deafen', { code: 'F5', label: 'F5' })).toEqual({ deafen: { code: 'F5', label: 'F5' } })
    expect(rebind(keys, 'mute', null)).toEqual({ deafen: { code: 'F6', label: 'F6' } })
  })

  test('the push-to-talk key is never taken by a switch', () => {
    expect(rebind({}, 'mute', { code: 'KeyV', label: 'V' }, 'KeyV')).toBeNull()
    expect(rebind({}, 'mute', { code: 'Ctrl+KeyV', label: 'Ctrl + V' }, 'KeyV')).toEqual({ mute: { code: 'Ctrl+KeyV', label: 'Ctrl + V' } })
  })

  test('labels follow the language and the system', () => {
    expect(labelChord(['Ctrl', 'Shift'], 'M', 'fr')).toBe('Ctrl + Maj + M')
    expect(labelChord(['Ctrl', 'Shift'], 'M', 'en')).toBe('Ctrl + Shift + M')
    expect(labelChord(['Meta', 'Alt'], 'K', 'en', true)).toBe('Cmd + Option + K')
    expect(labelChord(['Meta'], 'K', 'en')).toBe('Win + K')
  })

  test('synthetic browser KeyboardEvents without code (e.g. autofill) never throw', () => {
    expect(modOf(undefined)).toBeNull()
    expect(modOf('')).toBeNull()
    expect(chordOf(undefined, { ...none, ctrl: true })).toBe('')
    expect(split(undefined)).toEqual({ code: '', mods: [] })
    expect(actionFor({ mute: { code: 'Ctrl+KeyM', label: 'Ctrl + M' } }, '')).toBeNull()
  })
})
