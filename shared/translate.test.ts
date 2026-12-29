import { describe, expect, test } from 'bun:test'
import {
  defaultTranslateTarget,
  filterTranslateLangs,
  isLikelyForeignLanguage,
  normalizeTranslateLang,
  pushRecentTranslateLang,
  shouldSkipAutoTranslate,
  TRANSLATE_LANGS,
  TRANSLATE_RECENT_MAX,
  translateLangInfo,
} from './translate'

describe('shared/translate', () => {
  test('normalizeTranslateLang handles BCP-47 locales and rejects unknown codes', () => {
    expect(normalizeTranslateLang('es-CO')).toBe('es')
    expect(normalizeTranslateLang('pt_BR')).toBe('pt')
    expect(normalizeTranslateLang('TR')).toBe('tr')
    expect(normalizeTranslateLang('fr-FR')).toBe('fr')
    expect(normalizeTranslateLang('auto')).toBeNull()
    expect(normalizeTranslateLang('xx-YY')).toBeNull()
    expect(normalizeTranslateLang('')).toBeNull()
  })

  test('defaultTranslateTarget prefers override -> device locale -> UI lang -> en', () => {
    expect(defaultTranslateTarget('de', 'es-CO', 'en')).toBe('de')
    expect(defaultTranslateTarget('auto', 'es-CO', 'en')).toBe('es')
    expect(defaultTranslateTarget('', 'tr-TR', 'en')).toBe('tr')
    expect(defaultTranslateTarget('', 'sv-SE', 'fr')).toBe('fr')
    expect(defaultTranslateTarget(null, null, null)).toBe('en')
  })

  test('shouldSkipAutoTranslate skips URLs, mentions, emoji-only and 1-letter messages', () => {
    expect(shouldSkipAutoTranslate('')).toBe(true)
    expect(shouldSkipAutoTranslate('   ')).toBe(true)
    expect(shouldSkipAutoTranslate('🔥😂👍')).toBe(true)
    expect(shouldSkipAutoTranslate('https://rooftop.gg/i/lobby')).toBe(true)
    expect(shouldSkipAutoTranslate('@JLAT @Ayk')).toBe(true)
    expect(shouldSkipAutoTranslate('?')).toBe(true)
    expect(shouldSkipAutoTranslate('a')).toBe(true)
    expect(shouldSkipAutoTranslate('Hola parcero! *se pone los audífonos*')).toBe(false)
    expect(shouldSkipAutoTranslate('wsh les reufs')).toBe(false)
    expect(shouldSkipAutoTranslate('こんにちは')).toBe(false)
  })

  test('every language in TRANSLATE_LANGS resolves cleanly', () => {
    expect(TRANSLATE_LANGS.length).toBeGreaterThanOrEqual(18)
    for (const lang of TRANSLATE_LANGS) {
      expect(translateLangInfo(lang.code)?.english).toBe(lang.english)
    }
    expect(translateLangInfo('hi')).toEqual({ code: 'hi', english: 'Hindi', native: 'हिन्दी' })
    expect(translateLangInfo('id')).toEqual({ code: 'id', english: 'Indonesian', native: 'Bahasa Indonesia' })
  })

  test('isLikelyForeignLanguage detects non-Latin scripts and Latin mismatches with low false positives', () => {
    // Non-Latin scripts
    expect(isLikelyForeignLanguage('Привет, как дела сегодня?', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('Привет, как дела сегодня?', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('今日はいい天気ですね', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('今日はいい天気ですね', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('안녕하세요 오늘 날씨가 좋네요', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('مرحبا كيف حالك اليوم', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('¯\\_(ツ)_/¯', 'fr')).toBe(false)

    // Latin mismatches
    expect(isLikelyForeignLanguage('Hey everyone, are we still playing tonight?', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('Hey everyone, are we still playing tonight?', 'en')).toBe(false)
    expect(isLikelyForeignLanguage('Salut tout le monde, on se retrouve demain soir ?', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('Salut tout le monde, on se retrouve demain soir ?', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('Hola amigos, ¿cómo están hoy? Vamos a jugar', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('Hola amigos, ¿cómo están hoy? Vamos a jugar', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('Hallo zusammen, können wir heute Abend spielen?', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('Hallo zusammen, können wir heute Abend spielen?', 'en')).toBe(true)
    expect(isLikelyForeignLanguage('Olá galera, tudo bem com vocês hoje?', 'fr')).toBe(true)
    expect(isLikelyForeignLanguage('Ciao ragazzi, come state oggi? Andiamo a giocare', 'en')).toBe(true)

    // Short slang, URLs, code, mentions, franglais -> no false positives
    expect(isLikelyForeignLanguage('', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('gg wp', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('ok cool bro', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('lol mdr 😂🔥', 'en')).toBe(false)
    expect(isLikelyForeignLanguage('https://rooftop.gg/r/very-long-room-url', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('@ayk @nicolas 1234567890', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('`const x = this.shouldNotTrigger();`', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('On a push le fix sur main, le build est green', 'fr')).toBe(false)
    expect(isLikelyForeignLanguage('Salut les gars, on lance une game de Valorant ?', 'fr')).toBe(false)
  })

  test('filterTranslateLangs matches native, English, French, accents, and short aliases', () => {
    expect(filterTranslateLangs('').length).toBe(TRANSLATE_LANGS.length)
    expect(filterTranslateLangs('jp').map((l) => l.code)).toContain('ja')
    expect(filterTranslateLangs('japonais').map((l) => l.code)).toEqual(['ja'])
    expect(filterTranslateLangs('francais').map((l) => l.code)).toEqual(['fr'])
    expect(filterTranslateLangs('日本語').map((l) => l.code)).toEqual(['ja'])
    expect(filterTranslateLangs('cn').map((l) => l.code)).toContain('zh')
    expect(filterTranslateLangs('br').map((l) => l.code)).toContain('pt')
    expect(filterTranslateLangs('zzz-not-a-lang')).toEqual([])
  })

  test('pushRecentTranslateLang deduplicates, promotes most recent, and caps length', () => {
    let recents = pushRecentTranslateLang([], 'ja')
    recents = pushRecentTranslateLang(recents, 'en')
    recents = pushRecentTranslateLang(recents, 'es')
    recents = pushRecentTranslateLang(recents, 'de')
    recents = pushRecentTranslateLang(recents, 'fr')
    expect(recents.length).toBe(TRANSLATE_RECENT_MAX)
    expect(recents).toEqual(['fr', 'de', 'es', 'en'])
    recents = pushRecentTranslateLang(recents, 'es')
    expect(recents).toEqual(['es', 'fr', 'de', 'en'])
    expect(pushRecentTranslateLang(recents, 'unknown')).toEqual(['es', 'fr', 'de', 'en'])
  })
})
