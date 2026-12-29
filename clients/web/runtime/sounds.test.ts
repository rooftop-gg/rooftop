import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { cleanSoundPack, isMsnSynthesizedCue, SOUND_PACKS, synthesizeMsnCueSamples, type MsnSynthesizedCue } from './sounds'

const SOUNDS_DIR = join(import.meta.dir, 'sounds')
const ROOFTOP_DIR = join(SOUNDS_DIR, 'rooftop')

describe('sound packs', () => {
  test('cleanSoundPack accepts known packs and defaults to neutral', () => {
    expect(SOUND_PACKS).toEqual(['neutral', 'rooftop', 'classic', 'msn'])
    expect(cleanSoundPack('rooftop')).toBe('rooftop')
    expect(cleanSoundPack('neutral')).toBe('neutral')
    expect(cleanSoundPack('classic')).toBe('classic')
    expect(cleanSoundPack('msn')).toBe('msn')
    expect(cleanSoundPack('unknown')).toBe('neutral')
    expect(cleanSoundPack(null)).toBe('neutral')
    expect(cleanSoundPack(undefined)).toBe('neutral')
  })

  test('msn nostalgic sound pack synthesizes bounded, audible cues including wizz', () => {
    const cues: MsnSynthesizedCue[] = ['wizz', 'message', 'chat', 'mention', 'online', 'join', 'enter', 'leave', 'out']
    for (const cue of cues) {
      expect(isMsnSynthesizedCue(cue)).toBe(true)
      const samples = synthesizeMsnCueSamples(cue, 48000)
      expect(samples.length).toBeGreaterThan(4800)
      let peak = 0
      let energy = 0
      for (let i = 0; i < samples.length; i += 1) {
        const v = samples[i]!
        expect(Number.isFinite(v)).toBe(true)
        if (Math.abs(v) > peak) peak = Math.abs(v)
        energy += v * v
      }
      expect(peak).toBeGreaterThan(0.1)
      expect(peak).toBeLessThanOrEqual(0.96)
      expect(energy).toBeGreaterThan(50)
    }
    expect(isMsnSynthesizedCue('mute')).toBe(false)
  })

  test('rooftop sound pack ships a valid non-empty MP3 for every classic UI cue', () => {
    const classicCues = readdirSync(SOUNDS_DIR)
      .filter((f) => f.endsWith('.mp3'))
      .sort()
    expect(classicCues.length).toBeGreaterThanOrEqual(26)
    for (const file of classicCues) {
      expect(readFileSync(join(SOUNDS_DIR, 'neutral', file)).length).toBeGreaterThan(0)
      const target = join(ROOFTOP_DIR, file)
      expect(existsSync(target)).toBe(true)
      expect(statSync(target).size).toBeGreaterThan(500)
    }
  })

  test('rooftop pack keeps the signature production wizz sound unchanged', () => {
    const classicWizz = readFileSync(join(SOUNDS_DIR, 'wizz.mp3'))
    const rooftopWizz = readFileSync(join(ROOFTOP_DIR, 'wizz.mp3'))
    expect(rooftopWizz.equals(classicWizz)).toBe(true)
  })
})
