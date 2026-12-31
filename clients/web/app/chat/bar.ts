/**
 * The bar one writes in: one for every conversation, Messages, a room's text, a call, a bubble. « + », the words, what
 * dresses them, then the GIFs, the emojis, the sounds, the wizz and the voice message. This file draws it and says what
 * it offers where it stands; composer.ts sends what is written in it. Its place on one line or two is its own width's
 * (chat/composer.css), never the screen's.
 */
import { textButton } from '../../buttons'
import { t } from '../../words'
import { translateLangInfo } from '../../../../shared/translate'
import { make } from '../core'
import {
  boardFor, boardMode, boardView, closeBoard, closeTagsOf, dmWizzBlockedReason,
  dmWizzResting, draftTranslateLangs, frontGifsAvailable, home, iconButton, maySoundIn, menu, openDraftTranslateMenu, openStyleMenu, recordingElsewhere, recordingNow,
  setDraftTranslateLang, talkViews, thumb, toggleBoard, tr, translateAvailable, translateReply, translatingDraft, triggerAttachmentPick, triggerDmWizzFor, whereKey, wizzTip, writingIn,
} from '../index'
import type { Composer } from './composer'
import type { TalkView } from './talk-view'

type BoardName = 'gif' | 'emoji' | 'sound'
/** Its buttons. */
export interface Bar {
  readonly plus: HTMLButtonElement
  /** The style and the language on, each a chip with its cross. */
  readonly chips: HTMLElement
  readonly translate: HTMLButtonElement
  readonly boards: Readonly<Record<BoardName, HTMLButtonElement>>
  readonly wizz: HTMLButtonElement
  readonly mic: HTMLButtonElement
}

/** Drawn in this form, once. */
export function drawBar(view: TalkView, form: HTMLElement): Pick<Composer, 'form' | 'field' | 'dress' | 'long' | 'send' | 'recording' | 'bar'> {
  const button = (cls: string, ico: string, label: string, press?: (from: HTMLButtonElement) => void): HTMLButtonElement => {
    const one = make('button', `b b-quiet b-icon ${cls}`)
    one.type = 'button'
    iconButton(one, ico, label)
    if (press) one.addEventListener('click', () => press(one))
    return one
  }
  const recording = make('div', 'voicerec-bar')
  recording.hidden = true
  const field = make('textarea', 'say-input')
  field.rows = 1
  field.spellcheck = true
  field.dir = 'auto'
  field.setAttribute('autocomplete', 'on')
  field.setAttribute('autocorrect', 'on')
  field.setAttribute('autocapitalize', 'sentences')
  field.setAttribute('aria-autocomplete', 'list')
  field.setAttribute('aria-controls', 'tagbox')
  const box = make('div', 'say-field')
  const inked = make('div', 'say-input-wrap')
  const [open, layer, close] = ['composer-frame composer-frame-open', 'draft-style-layer', 'composer-frame composer-frame-close'].map((cls) => {
    const one = make(cls === 'draft-style-layer' ? 'div' : 'span', cls)
    one.setAttribute('aria-hidden', 'true')
    one.hidden = true
    return one
  }) as [HTMLElement, HTMLElement, HTMLElement]
  inked.append(layer, field)
  box.append(open, inked, close)
  const long = make('div', 'saylong')
  long.hidden = true
  long.append(make('span'), textButton('b b-quiet', '', () => undefined))
  const plus = button('say-plus', 'plus', tr('Plus d’actions', 'More actions'), (from) => openPlusMenu(view, from))
  plus.setAttribute('aria-haspopup', 'menu')
  const chips = make('div', 'say-chips')
  const translate = button('say-translate', 'globe', tr('Traduire ma réponse', 'Translate my reply'), (from) => {
    closeBoard()
    translateReply(view, from)
  })
  translate.setAttribute('aria-haspopup', 'menu')
  translate.dataset.feature = 'chat.translate'
  translate.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
    closeBoard()
    openDraftTranslateMenu(translate, view)
  })
  // Their own presses, not ones beside the menu they open.
  for (const one of [plus, chips, translate]) one.addEventListener('click', (event) => event.stopPropagation())
  chips.hidden = true
  const board = (mode: BoardName, ico: string, label: string): HTMLButtonElement => {
    const one = button(`say-${mode}`, ico, label, (from) => {
      toggleBoard(mode, from, view)
      // Put away, one writes again: Enter then sends, it does not press the button.
      if (!boardMode && !thumb) field.focus()
    })
    one.setAttribute('aria-haspopup', 'dialog')
    return one
  }
  const boards = { gif: board('gif', 'gif', t.gifs), emoji: board('emoji', 'smile', t.emojis), sound: board('sound', 'music', t.soundbox) }
  const wizz = button('say-wizz', 'zap', t.wizzSend, () => triggerDmWizzFor(view.where().friend))
  const mic = button('say-mic', 'mic', tr('Message vocal', 'Voice message'))
  // On a phone only, where Enter starts a new line.
  const send = button('say-send', 'send', tr('Envoyer', 'Send'))
  send.classList.replace('b-quiet', 'b-main')
  send.type = 'submit'
  const row = make('div', 'say-row')
  row.append(recording, plus, box, chips, translate, boards.gif, boards.emoji, boards.sound, wizz, mic, send)
  const inner = make('div', 'say-in')
  inner.append(row)
  form.classList.add('say')
  form.append(long, inner)
  return { form, field, dress: { box, layer, open, close, worn: '' }, long, send, recording, bar: { plus, chips, translate, boards, wizz, mic } }
}

/** What it offers in its conversation, as it is now: what has no place there is not drawn, and leaves no hole. */
export function paintBar(say: Composer): void {
  const { translate, boards, wizz, mic } = say.bar
  const where = say.view.where()
  const { friend } = where
  const scope = whereKey(where)
  const hasDraftLang = Boolean(translateAvailable() && translateLangInfo(draftTranslateLangs.get(scope) ?? ''))
  translate.hidden = !translateAvailable() || hasDraftLang
  boards.gif.hidden = !frontGifsAvailable
  boards.sound.hidden = !maySoundIn(where)
  for (const [mode, one] of Object.entries(boards)) {
    const on = boardMode === mode && !boardFor && boardView === say.view
    one.classList.toggle('on', on)
    one.setAttribute('aria-expanded', String(on))
  }
  // Between friends and in a group; in a room it is the voice dock's, for those who talk there.
  wizz.hidden = !friend || !!home.friends.get(friend)?.official
  wizz.disabled = wizz.hidden || dmWizzResting(friend) || !!dmWizzBlockedReason(friend)
  name(wizz, wizzTip(friend))
  mic.disabled = recordingElsewhere(say)
  name(mic, mic.disabled ? `${tr('Message vocal', 'Voice message')} · ${recordingNow()}` : tr('Message vocal', 'Voice message'))
  say.form.classList.toggle('translating', translatingDraft(where))
  paintChips(say)
}
export const paintBars = (): void => { for (const { say } of talkViews) if (say) paintBar(say) }
const name = (button: HTMLButtonElement, said: string): void => { if (button.title !== said) { button.title = said; button.setAttribute('aria-label', said) } }

/** The language of one's answers when active: pressed to translate; cross clears it. */
function paintChips(say: Composer): void {
  const { view } = say
  const { chips } = say.bar
  const scope = whereKey(view.where())
  const lang = translateAvailable() ? translateLangInfo(draftTranslateLangs.get(scope) ?? '') : null
  const key = JSON.stringify([lang?.code, scope])
  if (chips.dataset.key === key) return
  chips.dataset.key = key
  const chip = (cls: string, words: string, said: string, use: (from: HTMLButtonElement) => void, off: string, remove: () => void): HTMLElement => {
    const one = make('span', `say-chip ${cls}`)
    const go: HTMLButtonElement = textButton('b b-quiet say-chip-go', words, () => use(go))
    name(go, said)
    const x = make('button', 'b b-quiet b-icon say-chip-x')
    x.type = 'button'
    iconButton(x, 'x', off)
    x.addEventListener('click', () => { remove(); if (!thumb) say.field.focus() })
    one.append(go, x)
    return one
  }
  const shown: HTMLElement[] = []
  if (lang) {
    const one = chip('say-chip-lang', lang.code.toUpperCase(), tr(`Traduire en ${lang.native} (clic droit : changer)`, `Translate to ${lang.native} (right-click: change)`),
      (from) => { closeBoard(); translateReply(view, from) }, tr('Effacer', 'Clear'), () => setDraftTranslateLang(scope, null))
    one.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeBoard()
      openDraftTranslateMenu(one, view)
    })
    shown.push(one)
  }
  chips.replaceChildren(...shown)
  chips.hidden = !shown.length
}

const plusTag = (view: TalkView): string => `plus:${whereKey(view.where())}`
const translateTag = (view: TalkView): string => `draft-translate:${whereKey(view.where())}`
/** Marked while its menu is open. */
export const syncPlus = (): void => {
  for (const view of talkViews) {
    view.say?.bar.plus.setAttribute('aria-expanded', String(menu.open && menu.tag === plusTag(view)))
    view.say?.bar.translate.setAttribute('aria-expanded', String(menu.open && menu.tag === translateTag(view)))
  }
}
/** The « + »: a file, the writing style, one's answer translated. */
function openPlusMenu(view: TalkView, from: HTMLElement): void {
  const tag = plusTag(view)
  if (menu.open && menu.tag === tag) { menu.close(true); return }
  closeBoard()
  closeTagsOf(view)
  menu.openFrom(from, (box) => {
    box.append(menu.item({ icon: 'paperclip', label: t.addFile, dataset: { plus: 'file' }, run: () => triggerAttachmentPick(view) }))
    const style = menu.item({ icon: 'palette', label: t.profileStyleBtn, dataset: { plus: 'style' }, run: () => openStyleMenu(view, from) })
    style.dataset.feature = 'chat.text_style'
    box.append(style)
    if (translateAvailable()) box.append(menu.item({ icon: 'globe', label: tr('Traduire ma réponse…', 'Translate my reply…'), dataset: { plus: 'translate' }, run: () => translateReply(view, from) }))
  }, { tag, classes: ['plusmenu'], preferAbove: true, returnTo: () => writingIn(view), ariaLabel: from.title })
}
