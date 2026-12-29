/**
 * Shared chat translation contract (allowlisted languages, auto-target detection, and quota defaults).
 * Mirrored in clients/desktop/crates/rooftop-net/src/translate.rs and server/services/translate.ts.
 */

export interface TranslateLanguage {
  readonly code: TranslateLang
  readonly english: string
  readonly native: string
}

export const TRANSLATE_LANGS = [
  { code: 'fr', english: 'French', native: 'Français' },
  { code: 'en', english: 'English', native: 'English' },
  { code: 'es', english: 'Spanish', native: 'Español' },
  { code: 'pt', english: 'Portuguese', native: 'Português' },
  { code: 'de', english: 'German', native: 'Deutsch' },
  { code: 'tr', english: 'Turkish', native: 'Türkçe' },
  { code: 'it', english: 'Italian', native: 'Italiano' },
  { code: 'nl', english: 'Dutch', native: 'Nederlands' },
  { code: 'pl', english: 'Polish', native: 'Polski' },
  { code: 'ru', english: 'Russian', native: 'Русский' },
  { code: 'uk', english: 'Ukrainian', native: 'Українська' },
  { code: 'ar', english: 'Arabic', native: 'العربية' },
  { code: 'ja', english: 'Japanese', native: '日本語' },
  { code: 'ko', english: 'Korean', native: '한국어' },
  { code: 'zh', english: 'Chinese', native: '中文' },
  { code: 'hi', english: 'Hindi', native: 'हिन्दी' },
  { code: 'vi', english: 'Vietnamese', native: 'Tiếng Việt' },
  { code: 'id', english: 'Indonesian', native: 'Bahasa Indonesia' },
] as const

export type TranslateLang = (typeof TRANSLATE_LANGS)[number]['code']

const LANG_BY_CODE = new Map<string, TranslateLanguage>(
  TRANSLATE_LANGS.map((entry) => [entry.code, entry]),
)

export const TRANSLATE_MAX_CHARS = 1000
export const TRANSLATE_USER_DAILY_LIMIT = 250
export const TRANSLATE_STAFF_DAILY_LIMIT = 600
export const TRANSLATE_GLOBAL_DAILY_LIMIT = 10000
export const TRANSLATE_BACKFILL_LIMIT = 20
export const TRANSLATE_RECENT_MAX = 4

function foldLangToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

const LANG_ALIASES: Readonly<Record<TranslateLang, readonly string[]>> = {
  fr: ['francais', 'french'],
  en: ['anglais', 'english'],
  es: ['espagnol', 'espanol', 'spanish'],
  pt: ['portugais', 'portugues', 'portuguese', 'br'],
  de: ['allemand', 'deutsch', 'german'],
  tr: ['turc', 'turkce', 'turkish'],
  it: ['italien', 'italiano', 'italian'],
  nl: ['neerlandais', 'nederlands', 'dutch'],
  pl: ['polonais', 'polski', 'polish'],
  ru: ['russe', 'russian'],
  uk: ['ukrainien', 'ukrainian', 'ua'],
  ar: ['arabe', 'arabic'],
  ja: ['japonais', 'japanese', 'jp'],
  ko: ['coreen', 'korean', 'kr'],
  zh: ['chinois', 'chinese', 'cn', 'mandarin'],
  hi: ['hindi', 'in'],
  vi: ['vietnamien', 'vietnamese', 'vn'],
  id: ['indonesien', 'indonesian'],
}

/** Filter allowlisted languages by native name, French/English name, code, or common alias. */
export function filterTranslateLangs(query: string): readonly TranslateLanguage[] {
  const q = foldLangToken(query)
  if (!q) return TRANSLATE_LANGS
  return TRANSLATE_LANGS.filter((entry) => {
    if (entry.code.includes(q)) return true
    if (foldLangToken(entry.native).includes(q)) return true
    if (foldLangToken(entry.english).includes(q)) return true
    return LANG_ALIASES[entry.code].some((alias) => alias.includes(q))
  })
}

/** Prepend a validated language code to the bounded recent-languages MRU list. */
export function pushRecentTranslateLang(
  current: readonly string[],
  rawCode: string,
  max = TRANSLATE_RECENT_MAX,
): TranslateLang[] {
  const code = normalizeTranslateLang(rawCode)
  const out: TranslateLang[] = []
  if (code) out.push(code)
  for (const item of current) {
    const norm = normalizeTranslateLang(item)
    if (norm && !out.includes(norm)) out.push(norm)
    if (out.length >= max) break
  }
  return out.slice(0, max)
}

/** Normalize a BCP-47 locale (e.g. `es-CO`, `pt_BR`, `FR`) to a supported TranslateLang, or null. */
export function normalizeTranslateLang(raw: string | null | undefined): TranslateLang | null {
  if (!raw || typeof raw !== 'string') return null
  const primary = raw.trim().toLowerCase().split(/[-_]/)[0] ?? ''
  return LANG_BY_CODE.has(primary) ? (primary as TranslateLang) : null
}

/** Look up the metadata for a validated language code. */
export function translateLangInfo(code: string | null | undefined): TranslateLanguage | null {
  const norm = normalizeTranslateLang(code)
  return norm ? (LANG_BY_CODE.get(norm) ?? null) : null
}

/**
 * Pick the reader's default target language:
 * 1. Explicit user setting override (if valid)
 * 2. Device/browser locale (so Colombian/Turkish/German users read in ES/TR/DE even when UI is EN/FR)
 * 3. Active Rooftop UI language (`fr` or `en`), falling back to `en`.
 */
export function defaultTranslateTarget(
  override: string | null | undefined,
  deviceLocale: string | null | undefined,
  uiLang: string | null | undefined,
): TranslateLang {
  return (
    normalizeTranslateLang(override)
    ?? normalizeTranslateLang(deviceLocale)
    ?? normalizeTranslateLang(uiLang)
    ?? 'en'
  )
}

const URL_RE = /https?:\/\/\S+/gi
const MENTION_RE = /@[A-Za-z0-9_.-]{2,32}/g
const LETTER_RE = /\p{L}/gu

/**
 * Skip auto-translating messages with no meaningful prose (URLs only, @mentions only, emojis only,
 * or 1-character ticks) so room auto-translate never wastes quota or adds noise.
 */
export function shouldSkipAutoTranslate(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  const stripped = trimmed
    .replace(URL_RE, ' ')
    .replace(MENTION_RE, ' ')
    .replace(/[*()[\]`~_]+/g, ' ')
    .trim()
  if (!stripped) return true
  const letters = stripped.match(LETTER_RE)
  if (!letters || letters.length < 2) return true
  return false
}

const FENCED_CODE_RE = /```[\s\S]*?```/g
const INLINE_CODE_RE = /`[^`\n]+`/g
const CHANNEL_TAG_RE = /#[A-Za-z0-9_-]+/g
const WWW_URL_RE = /\bwww\.\S+/gi
const NON_LATIN_FOREIGN_RE = /[\u0370-\u03FF\u1F00-\u1FFF\u0400-\u052F\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F\u0E00-\u0E7F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g
const ES_UNIQUE_RE = /[¿¡ñÑ]/
const DE_UNIQUE_RE = /[ßäöüÄÖÜ]/
const PT_UNIQUE_RE = /[ãõÃÕ]/
const FR_DIACRITIC_RE = /[éèêëàùçôîïœÉÈÊÀÇ]/

const FR_MARKERS = new Set([
  'bonjour', 'salut', 'merci', 'beaucoup', 'oui', 'mais', 'avec', 'pour', 'dans', 'sur',
  'tout', 'tous', 'toute', 'toutes', 'cette', 'cet', 'ces', 'vous', 'nous', 'ils', 'elles',
  'elle', 'notre', 'votre', 'leur', 'leurs', 'qui', 'que', 'quoi', 'quand', 'comment',
  'pourquoi', 'parce', 'aussi', 'très', 'tres', 'bien', 'rien', 'jamais', 'toujours',
  'encore', 'déjà', 'deja', 'maintenant', 'demain', 'hier', 'aujourd', 'suis', 'sommes',
  'êtes', 'etes', 'sont', 'avoir', 'être', 'etre', 'faire', 'fais', 'fait', 'peux', 'peut',
  'veux', 'veut', 'vais', 'allez', 'allons', 'vraiment', 'seulement', 'pendant', 'sans',
  'chez', 'donc', 'alors', 'voilà', 'voila', 'besoin', 'quelque', 'chose', 'personne',
  'temps', 'monde', 'petit', 'grand', 'nouveau', 'autre', 'autres', 'même', 'meme', 'après',
  'apres', 'avant', 'depuis', 'trop', 'moins', 'plus', 'est', 'une', 'des', 'les', 'aux',
  'pas', 'moi', 'toi', 'lui', "c'est", "j'ai", "j'suis", "n'est", "qu'il", "qu'on", "qu'est",
  "d'accord", "s'il", "aujourd'hui", 'peut-être',
])

const EN_MARKERS = new Set([
  'the', 'and', 'that', 'have', 'with', 'this', 'from', 'they', 'would', 'there', 'their',
  'what', 'about', 'which', 'when', 'make', 'like', 'just', 'know', 'take', 'into', 'your',
  'some', 'could', 'them', 'than', 'then', 'only', 'come', 'over', 'think', 'also', 'after',
  'work', 'first', 'well', 'even', 'want', 'because', 'these', 'give', 'most', 'very',
  'should', 'where', 'much', 'before', 'through', 'still', 'being', 'while', 'here', 'need',
  'going', 'getting', 'looking', 'trying', 'working', 'really', 'actually', 'probably',
  'already', 'always', 'never', 'maybe', 'please', 'thanks', 'thank', 'hello', 'everyone',
  'anyone', 'someone', 'something', 'nothing', 'everything', 'today', 'tomorrow', 'yesterday',
  'tonight', 'morning', 'evening', 'between', 'without', 'during', 'however', 'though',
  'although', 'whether', 'either', 'neither', 'every', 'other', 'another', 'both', 'each',
  'such', 'been', 'were', 'was', 'are', "isn't", "aren't", "wasn't", "weren't", "don't",
  "doesn't", "didn't", "won't", "wouldn't", "can't", "couldn't", "shouldn't", "haven't",
  "hasn't", "hadn't", "i'm", "you're", "we're", "they're", "he's", "she's", "it's", "that's",
  "there's", "what's", "who's", "i've", "you've", "we've", "they've", "i'll", "you'll",
  "we'll", "they'll", "i'd", "you'd", "we'd", "let's",
])

const ES_MARKERS = new Set([
  'hola', 'gracias', 'buenos', 'buenas', 'días', 'dias', 'noches', 'tardes', 'cómo', 'como',
  'estás', 'estas', 'estoy', 'está', 'están', 'estan', 'porque', 'también', 'tambien', 'pero',
  'para', 'todo', 'todos', 'toda', 'todas', 'ahora', 'después', 'despues', 'antes', 'siempre',
  'nunca', 'mucho', 'mucha', 'muchos', 'poco', 'muy', 'aquí', 'aqui', 'allí', 'alli', 'donde',
  'dónde', 'cuando', 'cuándo', 'quien', 'quién', 'qué', 'tengo', 'tienes', 'tiene', 'tenemos',
  'puedo', 'puedes', 'puede', 'podemos', 'quiero', 'quieres', 'quiere', 'hacer', 'hago',
  'hace', 'voy', 'vamos', 'somos', 'eres', 'ellos', 'ellas', 'nosotros', 'ustedes', 'conmigo',
  'contigo', 'mañana', 'manana', 'hoy', 'ayer', 'tiempo', 'amigo', 'amigos', 'trabajo',
  'casa', 'nada', 'algo', 'alguien', 'nadie', 'mejor', 'peor', 'nuevo', 'nueva', 'hacia',
  'hasta', 'desde', 'sobre', 'estos', 'eso', 'esto', 'jugar',
])

const DE_MARKERS = new Set([
  'hallo', 'danke', 'bitte', 'guten', 'morgen', 'abend', 'nacht', 'tschüss', 'tschuss',
  'nicht', 'aber', 'oder', 'und', 'auch', 'noch', 'schon', 'immer', 'wieder', 'heute',
  'gestern', 'jetzt', 'hier', 'dort', 'weil', 'wenn', 'dass', 'wie', 'wer', 'warum', 'woher',
  'wohin', 'ich', 'dich', 'mich', 'sich', 'wir', 'ihr', 'euch', 'mein', 'meine', 'dein',
  'deine', 'sein', 'seine', 'unser', 'unsere', 'haben', 'habe', 'hast', 'sind', 'bist',
  'seid', 'kann', 'kannst', 'können', 'konnen', 'muss', 'musst', 'müssen', 'mussen', 'will',
  'willst', 'wollen', 'machen', 'mache', 'macht', 'gehen', 'gehe', 'geht', 'kommen', 'komme',
  'kommt', 'sehr', 'viel', 'viele', 'wenig', 'gut', 'gute', 'schlecht', 'neu', 'neue',
  'alles', 'nichts', 'etwas', 'jemand', 'niemand', 'mit', 'für', 'fur', 'von', 'aus', 'bei',
  'nach', 'über', 'uber', 'unter', 'durch', 'ohne', 'gegen', 'zwischen', 'während', 'wahrend',
  'einfach', 'wirklich', 'vielleicht', 'natürlich', 'naturlich', 'gerade', 'gleich', 'später',
  'spater', 'zusammen', 'spielen',
])

const PT_MARKERS = new Set([
  'olá', 'ola', 'obrigado', 'obrigada', 'tudo', 'você', 'voce', 'vocês', 'voces', 'não',
  'nao', 'sim', 'muito', 'muita', 'muitos', 'também', 'tambem', 'agora', 'depois', 'antes',
  'sempre', 'nunca', 'hoje', 'amanhã', 'amanha', 'ontem', 'aqui', 'onde', 'quando', 'porque',
  'como', 'tenho', 'tens', 'tem', 'temos', 'posso', 'pode', 'podemos', 'quero', 'quer',
  'queremos', 'fazer', 'faço', 'faco', 'faz', 'estou', 'está', 'estão', 'estao', 'estamos',
  'somos', 'eles', 'elas', 'nós', 'nos', 'comigo', 'contigo', 'então', 'entao', 'ainda',
  'melhor', 'novo', 'nova', 'nada', 'algo', 'alguém', 'alguem', 'ninguém', 'ninguem', 'sobre',
  'até', 'ate', 'desde', 'para', 'pelo', 'pela', 'isso', 'isto', 'esse', 'essa', 'bom', 'boa',
  'dia', 'noite', 'tarde', 'galera', 'beleza',
])

const IT_MARKERS = new Set([
  'ciao', 'grazie', 'prego', 'buongiorno', 'buonasera', 'buonanotte', 'perché', 'perche',
  'anche', 'sempre', 'adesso', 'oggi', 'domani', 'ieri', 'molto', 'molti', 'poco', 'bene',
  'male', 'dove', 'quando', 'come', 'cosa', 'chi', 'sono', 'siamo', 'siete', 'abbiamo',
  'avete', 'hanno', 'posso', 'puoi', 'può', 'puo', 'possiamo', 'voglio', 'vuoi', 'vuole',
  'vogliamo', 'fare', 'faccio', 'fatto', 'andare', 'vado', 'andiamo', 'tutto', 'tutti',
  'tutta', 'tutte', 'niente', 'nulla', 'qualcosa', 'qualcuno', 'nessuno', 'questo', 'questa',
  'questi', 'queste', 'quello', 'quella', 'quelli', 'quelle', 'loro', 'nostro', 'vostro',
  'senza', 'dopo', 'prima', 'ancora', 'subito', 'davvero', 'forse', 'insieme', 'ragazzi',
  'amico', 'amici', 'lavoro', 'tempo', 'giorno', 'notte', 'sera', 'mattina', 'allora',
  'quindi', 'invece', 'però', 'pero', 'proprio', 'giocare',
])

/**
 * Fast, zero-dependency, low-false-positive language mismatch detector.
 * Returns `true` when `text` is clearly written in a language other than `uiLang`
 * so the UI can surface a subtle inline `🌐 Traduire` / `🌐 Translate` button.
 * Mirrored in `clients/desktop/crates/rooftop-net/src/translate.rs`.
 */
export function isLikelyForeignLanguage(text: string, uiLang: 'fr' | 'en'): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > TRANSLATE_MAX_CHARS) return false

  const cleaned = trimmed
    .replace(FENCED_CODE_RE, ' ')
    .replace(INLINE_CODE_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(WWW_URL_RE, ' ')
    .replace(MENTION_RE, ' ')
    .replace(CHANNEL_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return false

  // 1. Non-Latin scripts (Cyrillic, CJK, Arabic, Greek, Korean, Thai, Devanagari, Hebrew)
  const nonLatinMatches = cleaned.match(NON_LATIN_FOREIGN_RE)
  const nonLatinCount = nonLatinMatches ? nonLatinMatches.length : 0
  if (nonLatinCount >= 4) {
    const allLetters = cleaned.match(LETTER_RE)
    const latinCount = (allLetters ? allLetters.length : 0) - nonLatinCount
    if (nonLatinCount >= latinCount) return true
  }

  // 2. For Latin scripts, ignore short messages (< 12 chars or < 3 words).
  if (cleaned.length < 12) return false
  const words = cleaned
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .match(/\p{L}+(?:['’]\p{L}+)*/gu)
  if (!words || words.length < 3) return false

  let frScore = 0
  let enScore = 0
  let esScore = 0
  let deScore = 0
  let ptScore = 0
  let itScore = 0

  for (const w of words) {
    if (FR_MARKERS.has(w)) frScore += 1
    if (EN_MARKERS.has(w)) enScore += 1
    if (ES_MARKERS.has(w)) esScore += 1
    if (DE_MARKERS.has(w)) deScore += 1
    if (PT_MARKERS.has(w)) ptScore += 1
    if (IT_MARKERS.has(w)) itScore += 1
  }

  if (ES_UNIQUE_RE.test(cleaned)) esScore += 1
  if (DE_UNIQUE_RE.test(cleaned) && deScore >= 1) deScore += 1
  if (PT_UNIQUE_RE.test(cleaned) && ptScore >= 1) ptScore += 1
  if (FR_DIACRITIC_RE.test(cleaned) && frScore >= 1) frScore += 1

  if (uiLang === 'fr') {
    const bestForeign = Math.max(enScore, esScore, deScore, ptScore, itScore)
    return (bestForeign >= 2 && frScore === 0) || (bestForeign >= 4 && bestForeign >= frScore * 3)
  }
  const bestForeign = Math.max(frScore, esScore, deScore, ptScore, itScore)
  return (bestForeign >= 2 && enScore === 0) || (bestForeign >= 4 && bestForeign >= enScore * 3)
}

/**
 * True when `text` contains Japanese Hiragana or Katakana (fullwidth, phonetic extensions, or
 * halfwidth katakana), excluding shared punctuation like `・` (U+30FB) so Chinese text with
 * middle dots or kaomoji like `(・ω・)` keeps Chinese Hanzi glyphs.
 * Mirrored in `clients/desktop/crates/rooftop-core/src/theme.rs::text_has_japanese_kana`.
 */
const JP_KANA_RE = /[\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FD-\u30FF\u31F0-\u31FF\uFF66-\uFF6F\uFF71-\uFF9D]/

export function hasJapaneseKana(text: string): boolean {
  return JP_KANA_RE.test(text)
}
