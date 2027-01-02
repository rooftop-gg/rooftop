/** Live translation of drafts and messages. */
import { extractInvites, gifIn, type Message } from '../../../../shared/protocol'
import { onlyEmoji } from '../../runtime/emoji'
import { textButton } from '../../buttons'
import {
  type TranslateLang, normalizeTranslateLang, translateLangInfo, TRANSLATE_MAX_CHARS,
  defaultTranslateTarget, shouldSkipAutoTranslate,
  filterTranslateLangs, pushRecentTranslateLang,
} from '../../../../shared/translate'
import { lang } from '../../words'
import { addresses, kept, make, net, rooftop } from '../core'
import '../shell'
import { type DraftPlace, sendDraft } from './draft-stay'
import { latestToTranslate } from './translate-latest'
import { pace } from '../paint-pace'
import {
  closeMenu, composerFor, dmDockHolds, draftIn, frontTranslateAvailable, home, inviteScope, isEncryptedChannel, menu, paint,
  paintLines, putDraft, showNoticeToast, tr, whereKey, paintBars, writingIn,
} from '../index'
import type { TalkView, Where } from './talk-view'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const translateState = {} as {
  feedbackVoiceRestore: { muted: boolean; deafened: boolean } | null
  translateUiRev: number
  translateAutoPausedUntil: number
}

// ---- Live Chat Translation (Open-core OpenAI-compatible server endpoint) ----
const TRANSLATE_ENABLED_KEY = 'rooftop.translateEnabled'
export const TRANSLATE_TARGET_KEY = 'rooftop.translateTarget'
const TRANSLATE_ROOMS_KEY = 'rooftop.translateRooms'
const DRAFT_TRANSLATE_LANGS_KEY = 'rooftop.draftTranslateLangs'
const RECENT_TRANSLATE_LANGS_KEY = 'rooftop.recentTranslateLangs'
const TRANSLATED_MSGS_STORAGE_KEY = 'rooftop.translatedMsgs'
const TRANSLATED_MSGS_CAP = 2000
const TRANSLATED_MSGS_PERSIST_CAP = 500

interface TranslatedMsgEntry {
  sourceText: string
  text: string
  targetLang: TranslateLang
  showOriginal: boolean
  sameLanguage?: boolean
  e2ee?: boolean
}

translateState.translateUiRev = 0
translateState.translateAutoPausedUntil = 0
export const translateFailedAuto = new Set<string>()

export const translatedMsgs = new Map<string, TranslatedMsgEntry>(
  (() => {
    try {
      const parsed = JSON.parse(kept.get(TRANSLATED_MSGS_STORAGE_KEY) || '[]')
      if (!Array.isArray(parsed)) return []
      const out: Array<[string, TranslatedMsgEntry]> = []
      for (const item of parsed) {
        if (!Array.isArray(item) || item.length !== 2) continue
        const [k, v] = item as [unknown, Partial<TranslatedMsgEntry> | null]
        const normLang = typeof v?.targetLang === 'string' ? normalizeTranslateLang(v.targetLang) : null
        if (typeof k !== 'string' || !k || !normLang || typeof v?.sourceText !== 'string' || typeof v?.text !== 'string') continue
        // Kept by an earlier version, which translated the beginning alone.
        if (v.sourceText.length > TRANSLATE_MAX_CHARS) continue
        out.push([k, {
          sourceText: v.sourceText,
          text: v.text,
          targetLang: normLang,
          showOriginal: Boolean(v.showOriginal),
          ...(v.sameLanguage ? { sameLanguage: true } : {}),
        }])
        if (out.length >= TRANSLATED_MSGS_PERSIST_CAP) break
      }
      return out
    } catch { return [] }
  })(),
)

export function saveTranslatedMsgsCache(): void {
  const persistable: Array<[string, Omit<TranslatedMsgEntry, 'e2ee'>]> = []
  for (const [k, v] of translatedMsgs) {
    if (v.e2ee) continue
    persistable.push([k, {
      sourceText: v.sourceText,
      text: v.text,
      targetLang: v.targetLang,
      showOriginal: v.showOriginal,
      ...(v.sameLanguage ? { sameLanguage: true } : {}),
    }])
  }
  const tail = persistable.slice(-TRANSLATED_MSGS_PERSIST_CAP)
  kept.set(TRANSLATED_MSGS_STORAGE_KEY, JSON.stringify(tail))
}

let recentTranslateLangs: TranslateLang[] = (() => {
  try {
    const parsed = JSON.parse(kept.get(RECENT_TRANSLATE_LANGS_KEY) || '[]')
    if (!Array.isArray(parsed)) return []
    const out: TranslateLang[] = []
    for (const item of parsed) {
      const norm = typeof item === 'string' ? normalizeTranslateLang(item) : null
      if (norm && !out.includes(norm)) out.push(norm)
      if (out.length >= 4) break
    }
    return out
  } catch { return [] }
})()

export function recordRecentTranslateLang(code: string): void {
  const next = pushRecentTranslateLang(recentTranslateLangs, code)
  recentTranslateLangs = next
  kept.set(RECENT_TRANSLATE_LANGS_KEY, JSON.stringify(next))
}
const translatingKeys = new Set<string>()
const translatedRooms = new Set<string>(
  (() => {
    try {
      const parsed = JSON.parse(kept.get(TRANSLATE_ROOMS_KEY) || '[]')
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 200) : []
    } catch { return [] }
  })(),
)
let translateQuotaToastAt = 0
let translationSession = 0
/**
 * A room translated as a whole changes line after line: what is asked, then each answer, is drawn together. Never on the
 * spot either: it is asked for while the lines are being drawn, and each would draw them all again inside that drawing.
 */
const answers = pace()
const paintAnswers = (): void => {
  answers.started()
  paintLines()
  answers.ended()
}
/** The drafts being translated, one at most for each conversation: a second request takes the place of the first. */
const draftTranslating = new Map<string, symbol>()

export function resetTranslationSession(): void {
  translationSession++
  answers.started()
  draftTranslating.clear()
  translatedMsgs.clear()
  translatingKeys.clear()
  translateFailedAuto.clear()
  recentTranslateLangs = []
  translateState.translateAutoPausedUntil = 0
  translateState.translateUiRev++
}
export const draftTranslateLangs = new Map<string, TranslateLang>(
  (() => {
    try {
      const parsed = JSON.parse(kept.get(DRAFT_TRANSLATE_LANGS_KEY) || '{}') as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') return []
      const out: Array<[string, TranslateLang]> = []
      for (const [k, v] of Object.entries(parsed)) {
        const norm = typeof v === 'string' ? normalizeTranslateLang(v) : null
        if (k && norm) out.push([k, norm])
        if (out.length >= 100) break
      }
      return out
    } catch { return [] }
  })(),
)

/** What is known now of a conversation being written in: only a live connection says whether it is encrypted. */
function draftPlaceNow({ friend, channel, base }: Where): DraftPlace {
  // Folded in its bubble, it is still being written in.
  const open = !!composerFor(whereKey({ friend, channel, base })) || dmDockHolds(friend)
  if (friend) return { open, told: home.live, encrypted: home.isDmE2eeEnabled(friend) }
  return {
    open: open && net.base === base,
    told: net.status === 'online' && net.channels.some((one) => one.id === channel),
    encrypted: isEncryptedChannel(channel),
  }
}

function sayEncryptedStays(): void {
  showNoticeToast(tr(
    'Traduction serveur désactivée sur les messages chiffrés de bout en bout.',
    'Server translation is disabled on end-to-end encrypted messages.',
  ))
}

export const tooLongWords = (): string => tr('Message trop long pour la traduction (1 000 caractères max).', 'Message too long to translate (1,000 chars max).')

function sayTooLong(): void {
  showNoticeToast(tooLongWords(), 'warn')
}

export function setDraftTranslateLang(scope: string, next: TranslateLang | null): void {
  if (!scope) return
  if (next) {
    if (draftTranslateLangs.get(scope) === next) return
    while (draftTranslateLangs.size >= 100) {
      const oldest = draftTranslateLangs.keys().next().value
      if (!oldest) break
      draftTranslateLangs.delete(oldest)
    }
    draftTranslateLangs.set(scope, next)
    recordRecentTranslateLang(next)
  } else {
    if (!draftTranslateLangs.delete(scope)) return
  }
  kept.set(DRAFT_TRANSLATE_LANGS_KEY, JSON.stringify(Object.fromEntries(draftTranslateLangs)))
  paintBars()
}

/** What is written there is being translated: its bar says so. */
export const translatingDraft = (where: Where): boolean => draftTranslating.has(whereKey(where))
/** The words written in this conversation, translated where they are: folded or opened in Messages meanwhile, they still are. */
async function requestTranslateDraft(where: Where, targetOverride?: TranslateLang): Promise<void> {
  if (!translateAvailable()) return
  const scope = whereKey(where)
  if (!scope) return
  const targetLang = targetOverride ?? draftTranslateLangs.get(scope)
  if (!targetLang) return
  const raw = draftIn(scope)
  const trimmed = raw.trim()
  if (!trimmed) return
  if (draftPlaceNow(where).encrypted) { sayEncryptedStays(); return }
  if (trimmed.length > TRANSLATE_MAX_CHARS) {
    sayTooLong()
    return
  }
  const base = (addresses.front || net.base || '').replace(/\/$/, '')
  if (!base) return
  const asked = Symbol(scope)
  const wanted = (): boolean => draftTranslating.get(scope) === asked
  draftTranslating.set(scope, asked)
  paintBars()
  try {
    const sent = await sendDraft(
      () => {
        const place = draftPlaceNow(where)
        return { ...place, open: place.open && wanted() }
      },
      async () => {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        try {
          const pass = await rooftop.account.pass(new URL(base).hostname)
          if (pass) headers.Authorization = `Bearer ${pass}`
        } catch { /* standalone self-hosted server without account service */ }
        return headers
      },
      (headers) => fetch(`${base}/api/translate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: raw, targetLang }),
        signal: AbortSignal.timeout(15000),
      }),
    )
    if (sent.stay) {
      if (sent.stay === 'encrypted') sayEncryptedStays()
      else if (sent.stay === 'unknown') showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
      return
    }
    const res = sent.answer
    const data = (await res.json().catch(() => ({}))) as { text?: string; sameLanguage?: boolean; error?: string; reason?: string; retryAfter?: number }
    if (!wanted() || !translateAvailable()) return
    if (!res.ok || !data.text) {
      if (res.status === 429) {
        showNoticeToast(
          data.error === 'quota_global'
            ? tr("Traduction temporairement indisponible aujourd'hui.", 'Translation is temporarily unavailable today.')
            : data.reason === 'burst'
              ? tr('Trop de traductions en peu de temps, réessaie dans quelques secondes.', 'Too many translations at once, try again in a few seconds.')
              : tr('Limite quotidienne de traduction atteinte.', 'Daily translation limit reached.'),
          'warn',
        )
      } else {
        showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
      }
      return
    }
    // Changed since, or left for another conversation: the words stay as they are.
    if (!draftPlaceNow(where).open || draftIn(scope) !== raw) return
    if (data.sameLanguage) {
      showNoticeToast(tr('Déjà dans cette langue.', 'Already in that language.'))
      return
    }
    putDraft(scope, data.text)
    // Back under the fingers, unless one is writing somewhere else by now.
    if (!document.activeElement?.matches('input, textarea')) composerFor(scope)?.field.focus()
  } catch {
    if (!wanted() || !translateAvailable()) return
    showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
  } finally {
    if (wanted()) {
      draftTranslating.delete(scope)
      paintBars()
    }
  }
}

/** What is written, in the language kept for this conversation; none kept yet, or nothing written, the languages are offered. */
export function translateReply(view: TalkView, from: HTMLElement): void {
  const where = view.where()
  if (draftTranslateLangs.has(whereKey(where)) && view.say.field.value.trim()) void requestTranslateDraft(where)
  else openDraftTranslateMenu(from, view)
}
export function openDraftTranslateMenu(btn: HTMLElement, view: TalkView): void {
  // The conversation it was opened for: the language chosen, and the words translated, are its own whatever is on screen by then.
  const where = view.where()
  const scope = whereKey(where)
  if (!scope) return
  if (draftPlaceNow(where).encrypted) { sayEncryptedStays(); return }
  const tag = `draft-translate:${scope}`
  if (menu.open && menu.tag === tag) { menu.close(true); return }
  const current = draftTranslateLangs.get(scope) ?? null
  menu.openFrom(btn, (box) => {
    const wrap = make('div', 'trlang-pop')
    wrap.addEventListener('click', (e) => e.stopPropagation())
    const head = make('div', 'trlang-head')
    head.append(make('b', '', tr('Traduire la réponse en', 'Translate reply to')))
    if (current) {
      const clr = textButton('b b-quiet b-sm', tr('Effacer', 'Clear'), () => {
        setDraftTranslateLang(scope, null)
        closeMenu()
      })
      head.append(clr)
    }
    const search = make('input', 'trlang-search') as HTMLInputElement
    search.type = 'search'
    search.placeholder = tr('Rechercher une langue…', 'Search a language…')
    search.autocomplete = 'off'
    search.spellcheck = false

    const body = make('div', 'trlang-body')
    const pickLang = (code: TranslateLang) => {
      setDraftTranslateLang(scope, code)
      closeMenu()
      void requestTranslateDraft(where, code)
    }

    const paintList = () => {
      body.replaceChildren()
      const q = search.value.trim()
      if (!q && recentTranslateLangs.length > 0) {
        body.append(make('small', 'stylepop-lbl', tr('Récents', 'Recent')))
        const recRow = make('div', 'trlang-recent')
        for (const code of recentTranslateLangs) {
          const info = translateLangInfo(code)
          if (!info) continue
          const chip = textButton(`b b-soft b-sm trlang-chip${current === code ? ' on' : ''}`, info.native, () => pickLang(code))
          recRow.append(chip)
        }
        body.append(recRow)
      }
      const list = filterTranslateLangs(q)
      if (list.length === 0) {
        body.append(make('div', 'trlang-empty', tr('Aucune langue trouvée', 'No language found')))
        return
      }
      if (!q && recentTranslateLangs.length > 0) {
        body.append(make('small', 'stylepop-lbl', tr('Toutes les langues', 'All languages')))
      }
      const grid = make('div', 'trlang-grid')
      for (const entry of list) {
        const b = make('button', `b b-soft b-sm trlang-item${current === entry.code ? ' on' : ''}`) as HTMLButtonElement
        b.type = 'button'
        b.append(make('span', 'trlang-native', entry.native))
        if (entry.english.toLowerCase() !== entry.native.toLowerCase()) {
          b.append(make('span', 'trlang-code', entry.code.toUpperCase()))
        }
        b.addEventListener('click', () => pickLang(entry.code))
        grid.append(b)
      }
      body.append(grid)
    }

    search.addEventListener('input', paintList)
    search.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        const first = filterTranslateLangs(search.value.trim())[0]
        if (first) {
          ev.preventDefault()
          pickLang(first.code)
        }
      }
    })
    paintList()
    wrap.append(head, search, body)
    box.append(wrap)
    queueMicrotask(() => search.focus())
  }, { tag, preferAbove: true, returnTo: () => writingIn(view), classes: ['trlang-menu'], ariaLabel: tr('Traduire la réponse en', 'Translate reply to') })
}

export function translateServerSupported(): boolean {
  return Boolean(frontTranslateAvailable || net.info?.translate)
}

export function translateEnabledByUser(): boolean {
  return kept.get(TRANSLATE_ENABLED_KEY) !== '0'
}

export function translateAvailable(): boolean {
  return translateServerSupported() && translateEnabledByUser()
}

export function setTranslateEnabled(on: boolean): void {
  kept.set(TRANSLATE_ENABLED_KEY, on ? '' : '0')
  if (!on) {
    translatingKeys.clear()
    draftTranslating.clear()
  }
  translateState.translateUiRev += 1
  paint()
  paintLines()
}

export function translateTargetLang(): TranslateLang {
  return defaultTranslateTarget(kept.get(TRANSLATE_TARGET_KEY), typeof navigator !== 'undefined' ? navigator.language : '', lang)
}

export function translateScopeKey(friend: string | null, channelId: string | null): string {
  if (friend) return `dm:${friend}`
  if (channelId) return `room:${channelId}`
  return ''
}

export function isRoomTranslateOn(scope: string): boolean {
  return !!scope && translatedRooms.has(scope)
}

function saveTranslatedRooms(): void {
  const arr = [...translatedRooms].slice(-200)
  kept.set(TRANSLATE_ROOMS_KEY, JSON.stringify(arr))
}

function msgTranslateKey(scope: string, messageId: number, targetLang: TranslateLang): string {
  return `${scope}:${messageId}:${targetLang}`
}

export function getMsgTranslationState(scope: string, messageId: number, rawText?: string): { key: string; entry?: TranslatedMsgEntry; loading: boolean } | null {
  if (!translateAvailable() || !scope || messageId <= 0) return null
  const targetLang = translateTargetLang()
  const key = msgTranslateKey(scope, messageId, targetLang)
  const rawEntry = translatedMsgs.get(key)
  const clean = rawText !== undefined ? extractInvites(rawText, inviteScope()).text.trim() : undefined
  const entry = rawEntry && (clean === undefined || rawEntry.sourceText === clean) ? rawEntry : undefined
  const loading = translatingKeys.has(key)
  if (!entry && !loading) return null
  return { key, entry, loading }
}

export function findMessageTextForTranslate({ friend: other, channel }: Where, id: number): { scope: string; text: string; e2ee?: boolean } | null {
  if (other) {
    const note = home.talk(other).notes.find((n) => n.id === id)
    if (!note) return null
    return { scope: translateScopeKey(other, null), text: note.text, e2ee: Boolean(note.e2ee) }
  }
  if (!channel) return null
  const msg = net.log(channel).messages.find((m) => m.id === id)
  if (!msg) return null
  return { scope: translateScopeKey(null, channel), text: msg.text, e2ee: Boolean(msg.e2ee) }
}

export async function requestTranslateMessage(scope: string, messageId: number, rawText: string, manual = false, isE2ee = false): Promise<void> {
  if (!translateAvailable() || !scope || messageId <= 0) return
  if (isE2ee) {
    if (manual) sayEncryptedStays()
    return
  }
  if (!manual && Date.now() < translateState.translateAutoPausedUntil) return
  const clean = extractInvites(rawText, inviteScope()).text.trim()
  if (!clean || gifIn(rawText) || onlyEmoji(rawText) || (!manual && shouldSkipAutoTranslate(clean))) return
  // Never its beginning alone: nothing would say that the rest is missing.
  if (clean.length > TRANSLATE_MAX_CHARS) {
    if (manual) sayTooLong()
    return
  }
  const targetLang = translateTargetLang()
  const key = msgTranslateKey(scope, messageId, targetLang)
  const failKey = `${key}|${clean}`
  if (!manual && translateFailedAuto.has(failKey)) return
  const existing = translatedMsgs.get(key)
    if (existing && existing.sourceText === clean) {
      if (manual) {
        if (existing.sameLanguage) {
          showNoticeToast(tr('Déjà dans ta langue.', 'Already in your language.'))
        } else {
          existing.showOriginal = !existing.showOriginal
          saveTranslatedMsgsCache()
          translateState.translateUiRev += 1
          paintLines()
        }
      }
      return
    }
  if (translatingKeys.has(key)) return
  const base = (addresses.front || net.base || '').replace(/\/$/, '')
  if (!base) return
  const session = translationSession
  // Asked by a press, it is drawn at once.
  const draw = manual ? paintLines : (): void => answers.soon(paintAnswers)
  translatingKeys.add(key)
  translateState.translateUiRev += 1
  draw()
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    try {
      const pass = await rooftop.account.pass(new URL(base).hostname)
      if (pass) headers.Authorization = `Bearer ${pass}`
    } catch { /* standalone self-hosted server without account service */ }
    if (session !== translationSession) return
    const res = await fetch(`${base}/api/translate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: clean, targetLang }),
    })
    const data = (await res.json().catch(() => ({}))) as { text?: string; sameLanguage?: boolean; error?: string; reason?: string; retryAfter?: number }
    if (session !== translationSession || !translateAvailable()) return
    if (!res.ok || !data.text) {
      if (res.status === 429) {
        const waitMs = data.reason === 'burst'
          ? Math.max(10_000, Math.min(60_000, Math.round((data.retryAfter ?? 15) * 1000)))
          : 60_000
        translateState.translateAutoPausedUntil = Date.now() + waitMs
      } else if (!manual) {
        if (translateFailedAuto.size >= 256) translateFailedAuto.clear()
        translateFailedAuto.add(failKey)
      }
      if (res.status === 429 && (manual || Date.now() - translateQuotaToastAt > 30_000)) {
        translateQuotaToastAt = Date.now()
        showNoticeToast(
          data.error === 'quota_global'
            ? tr("Traduction temporairement indisponible aujourd'hui.", 'Translation is temporarily unavailable today.')
            : data.reason === 'burst'
              ? tr('Trop de traductions en peu de temps, réessaie dans quelques secondes.', 'Too many translations at once, try again in a few seconds.')
              : tr('Limite quotidienne de traduction atteinte.', 'Daily translation limit reached.'),
          'warn',
        )
      } else if (manual && res.status !== 429) {
        showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
      }
      return
    }
    translateFailedAuto.delete(failKey)
    if (translatedMsgs.size >= TRANSLATED_MSGS_CAP) {
      const oldest = translatedMsgs.keys().next().value
      if (oldest) translatedMsgs.delete(oldest)
    }
    const sameLanguage = Boolean(data.sameLanguage)
    if (sameLanguage && manual) {
      showNoticeToast(tr('Déjà dans ta langue.', 'Already in your language.'))
    }
    translatedMsgs.set(key, {
      sourceText: clean,
      text: data.text,
      targetLang,
      showOriginal: false,
      sameLanguage,
      ...(isE2ee ? { e2ee: true } : {}),
    })
    if (!isE2ee) saveTranslatedMsgsCache()
  } catch {
    if (session !== translationSession) return
    if (!manual) {
      if (translateFailedAuto.size >= 256) translateFailedAuto.clear()
      translateFailedAuto.add(failKey)
    }
    if (manual) showNoticeToast(tr('Traduction indisponible pour le moment.', 'Translation is unavailable right now.'), 'warn')
  } finally {
    if (session === translationSession) {
      translatingKeys.delete(key)
      translateState.translateUiRev += 1
      draw()
    }
  }
}

const wordsOf = (m: Message): string => extractInvites(m.text, inviteScope()).text.trim()

/** The words of someone else, that a conversation translated as a whole translates by itself. */
function translatedByItself(m: Message, myId: string): boolean {
  if (m.id <= 0 || m.wizz || m.sound || m.event || m.author === myId) return false
  const clean = wordsOf(m)
  return !!clean && !gifIn(m.text) && !onlyEmoji(m.text) && !shouldSkipAutoTranslate(clean)
}

/** Left in its own language in a conversation translated as a whole, because it is too long: its line says so. */
export function leftTooLong(scope: string, m: Message, myId: string): boolean {
  if (m.text.length <= TRANSLATE_MAX_CHARS || m.e2ee || !isRoomTranslateOn(scope) || !translateAvailable()) return false
  return wordsOf(m).length > TRANSLATE_MAX_CHARS && translatedByItself(m, myId)
}

export function autoTranslateVisible(scope: string, list: readonly Message[], myId: string): void {
  if (!translateAvailable() || !scope || !isRoomTranslateOn(scope)) return
  const targetLang = translateTargetLang()
  const candidates = latestToTranslate(list, (m) => translatedByItself(m, myId), (m) => {
    const key = msgTranslateKey(scope, m.id, targetLang)
    return translatingKeys.has(key) || translatedMsgs.get(key)?.sourceText === wordsOf(m)
  })
  for (const m of candidates) void requestTranslateMessage(scope, m.id, m.text, false)
}

export function toggleRoomTranslate(scope: string): void {
  if (!scope || !translateAvailable()) return
  const targetLang = translateTargetLang()
  const prefix = `${scope}:`
  if (translatedRooms.has(scope)) {
    translatedRooms.delete(scope)
    saveTranslatedRooms()
    for (const [k, v] of translatedMsgs) {
      if (k.startsWith(prefix) && v.targetLang === targetLang) v.showOriginal = true
    }
  } else {
    translatedRooms.add(scope)
    saveTranslatedRooms()
    for (const [k, v] of translatedMsgs) {
      if (k.startsWith(prefix) && v.targetLang === targetLang) v.showOriginal = false
    }
  }
  saveTranslatedMsgsCache()
  translateState.translateUiRev += 1
  paint()
  paintLines()
}

translateState.feedbackVoiceRestore = null
