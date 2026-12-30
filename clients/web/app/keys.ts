/** The keyboard: the window's own keys and push to talk. */
import { play as sound } from '../runtime/sounds'
import {
  type ToggleKeys, type ToggleAction, writes, type Hotkey, rebind, TOGGLE_ACTIONS, chordOf, labelChord, split,
  modOf, actionFor,
} from '../../../shared/hotkeys'
import { lang, tr } from '../words'
import { win } from '../scene'
import { $, net, rooftop, viewer, voice } from './core'
import { keptKey, keptToggles, shell } from './shell'
import {
  accountState, bigStream, boardMode, chatInFront, clearSettingsSearch, closeBoard, closeRoomModal,
  closeSotaModal, conversation, discoverPanel, dismissNew, exitTileFullscreen, filesWait, goBack, heroOf, inboxState, lootPanel,
  isTileFullscreen, joiningState, menu, newWrap, notesOpen, online, paint, paintControls, paintLines,
  paintPeople, paintSettings, readTags, recUi, escapeDock, mainView, replyIn, roomIsNew, searchState, serverSettings, setBigStream,
  setHero, setReply, settingsControlsState, shownRoomId, sotaModalMode, tagCount, thumb, toggleHeadControl,
  toggleMicControl, toggleSearch, touchedView, triggerInstantClip, viewAt,
} from './index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const keysState = {} as {
  capturing: boolean
  capturingToggle: ToggleAction | null
  toggleRefused: ToggleAction | null
  toggleMoved: ToggleAction | null
}

// ---- the key: the window's own events

export let binding = thumb ? { code: 'thumb', label: '' } : keptKey
keysState.capturing = false
// The shortcuts for the mic and the headset: a chord each, a tap switches. Kept like the push-to-talk key.
export let toggleBinds: ToggleKeys = keptToggles
keysState.capturingToggle = null
/** The switch whose chosen key was refused, said under its row until the next choice. */
keysState.toggleRefused = null
/** The switch whose key the other one just took, said under its row so it does not go unseen. */
keysState.toggleMoved = null
const onMac = /Mac/.test(navigator.platform)
export const typing = (): boolean => document.hasFocus() && /^(INPUT|SELECT)$/.test(document.activeElement?.tagName ?? '')

let keyDown = false
export function talk(held: boolean): void {
  voice.ptt(held)
  $('#mic').classList.toggle('held', held && voice.settings.mode === 'ptt')
  // The key's own small sound, when it carries a voice.
  if (held !== keyDown) {
    keyDown = held
    if (voice.channel && voice.settings.mode === 'ptt' && !voice.muted && !voice.deafened) sound(held ? 'pttOn' : 'pttOff')
  }
}
const runToggle = (action: ToggleAction): void => {
  if (action === 'mute') toggleMicControl(); else toggleHeadControl()
  // The settings show which key was heard: its keycap lights a moment.
  const cap = document.querySelector<HTMLElement>(`#settings .keycap[data-toggle="${action}"]`)
  if (cap) { cap.classList.remove('lit'); void cap.offsetWidth; cap.classList.add('lit') }
}
/** Writing in a field of ours: a chord that types a letter is left to it. */
const writingHere = (): boolean => {
  const el = document.activeElement as HTMLElement | null
  return document.hasFocus() && !!el && (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable)
}
const tapAllowed = (action: ToggleAction): boolean => {
  const chord = toggleBinds[action]?.code
  return !!chord && !keysState.capturing && !keysState.capturingToggle && !(writes(chord) && writingHere())
}
/** Nothing stands over the conversation last touched: what is typed is for it. The home hides Messages, never a bubble. */
const conversationInFront = (): boolean => !menu.open
  && !boardMode
  && !settingsControlsState.prefs
  && !notesOpen
  && !sotaModalMode
  && !joiningState.roomModalId
  && !recUi.open
  && !viewer.shown
  && !discoverPanel.isOpen()
  && !lootPanel.isOpen()
  && !(shell.isHomeOpen() && touchedView().main)
  && !document.querySelector('dialog[open]')
const heldOf = (event: KeyboardEvent | MouseEvent): { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean } => ({ ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey })
export const bindToggle = (action: ToggleAction, key: Hotkey | null): void => {
  const next = rebind(toggleBinds, action, key, binding?.code)
  if (!next) { keysState.toggleRefused = action; paintSettings(); return }
  keysState.toggleMoved = null
  for (const other of TOGGLE_ACTIONS) if (other !== action && toggleBinds[other] && !next[other]) { keysState.toggleMoved = other; void rooftop.keysBind(other, null) }
  toggleBinds = next
  keysState.capturingToggle = null
  keysState.toggleRefused = null
  void rooftop.keysBind(action, key)
  paintSettings()
  paintPeople()
  paintLines()
  paintControls()
}
const labelOf = (event: KeyboardEvent): string => {
  const key = event.key ?? ''
  const code = event.code ?? ''
  if (key.length === 1 && key !== ' ') return key.toUpperCase()
  if (code === 'Space') return tr('Espace', 'Space')
  return code.replace(/^(Control|Shift|Alt|Meta)(Left|Right)$/, (_all, key: string, side: string) => `${key === 'Control' ? 'Ctrl' : key}${side === 'Right' ? (lang === 'fr' ? ' D' : ' R') : ''}`) // lang-ok: the side of a key
}
/** The key of a chord as shown: a digit stays a digit under Shift. */
const chordLabel = (event: KeyboardEvent): string => {
  const code = event.code ?? ''
  const chord = chordOf(code, heldOf(event))
  return labelChord(split(chord).mods, code.match(/^Digit(\d)$/)?.[1] ?? labelOf(event), lang, onMac)
}
const bind = (key: { code: string; label: string }): void => {
  binding = key
  keysState.capturing = false
  // The newest choice wins: a switch on the same key lets it go.
  for (const action of TOGGLE_ACTIONS) if (toggleBinds[action]?.code === key.code) { toggleBinds = { ...toggleBinds, [action]: undefined }; void rooftop.keysBind(action, null) }
  void rooftop.pttBind(key)
  paintSettings()
  paintPeople()
  paintLines()
  paintControls()
}
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key ?? '').toLowerCase() === 'c' && (voice.channel || voice.call)) {
    event.preventDefault()
    void triggerInstantClip()
    return
  }
  if (
    !keysState.capturing
    && !keysState.capturingToggle
    && (event.ctrlKey || event.metaKey)
    && !event.shiftKey
    && !event.altKey
    && ((event.key ?? '').toLowerCase() === 'f' || (settingsControlsState.prefs && (event.key ?? '').toLowerCase() === 'k'))
  ) {
    if (settingsControlsState.prefs) {
      const searchInput = document.getElementById('settings-search-input') as HTMLInputElement | null
      if (searchInput) {
        event.preventDefault()
        event.stopImmediatePropagation()
        searchInput.focus()
        searchInput.select()
        return
      }
    } else if (accountState.inside && !touchedView().main) {
      // A small window last touched: its conversation, not the one behind it.
      event.preventDefault()
      toggleSearch(touchedView().where().friend)
      return
    } else if (accountState.inside && chatInFront()) {
      event.preventDefault()
      toggleSearch()
      return
    }
  }
  if (keysState.capturingToggle) {
    event.preventDefault()
    if (event.key === 'Escape') { keysState.capturingToggle = null; keysState.toggleRefused = null; paintSettings(); return }
    if (!event.code) return
    // A modifier waits for its key, or for its own release to stand alone.
    if (modOf(event.code)) return
    bindToggle(keysState.capturingToggle, { code: chordOf(event.code, heldOf(event)), label: chordLabel(event) })
    return
  }
  if (keysState.capturing) {
    event.preventDefault()
    if (event.key === 'Escape') { keysState.capturing = false; paintSettings(); paintPeople(); paintLines(); return }
    if (!event.code) return
    bind({ code: event.code, label: labelOf(event) })
    return
  }
  if (event.key === 'Escape' && !event.defaultPrevented && menu.open) { event.preventDefault(); if (!menu.popSub()) menu.close(true); return }
  // The viewer is over everything. A key held to talk stays that one during a call.
  if (viewer.shown && !event.defaultPrevented && !(event.code === binding?.code && voice.channel) && viewer.key(event)) { event.preventDefault(); return }
  if (event.key === 'Escape' && !event.defaultPrevented) {
    if (serverSettings.closeTop()) { event.preventDefault(); return }
    if (joiningState.roomModalId) { event.preventDefault(); closeRoomModal(); return }
    if (sotaModalMode) { event.preventDefault(); closeSotaModal(true); return }
    if (recUi.open) { event.preventDefault(); recUi.close(); return }
    if (boardMode) { event.preventDefault(); closeBoard(); return }
    // The small window the keys are in, or, with the keyboard nowhere, the one last touched.
    const at = viewAt(document.activeElement) ?? (document.activeElement === document.body && conversationInFront() ? touchedView() : undefined)
    // Words selected in a small window are let go first: it stays as it is.
    const picked = getSelection()
    if (at && !at.main && picked && !picked.isCollapsed) { event.preventDefault(); picked.removeAllRanges(); return }
    if (at && escapeDock(at)) { event.preventDefault(); return }
    if (replyIn(mainView.say)) { event.preventDefault(); setReply(mainView, null); return }
    if (heroOf) { event.preventDefault(); setHero(null); return }
    if (settingsControlsState.prefs && settingsControlsState.settingsSearchQuery.trim()) { event.preventDefault(); clearSettingsSearch(); return }
    if (settingsControlsState.prefs || notesOpen) { event.preventDefault(); goBack(); return }
    if (discoverPanel.isOpen()) { event.preventDefault(); goBack(); return }
    if (lootPanel.isOpen()) { event.preventDefault(); goBack(); return }
    if (isTileFullscreen()) { event.preventDefault(); exitTileFullscreen(); return }
    if (bigStream) { event.preventDefault(); setBigStream(bigStream); return }
    if (searchState.newBanner && !newWrap.hidden && !win.classList.contains('chat-closed')) { event.preventDefault(); dismissNew(); return }
    if (online() && inboxState.tab === 'community' && !shell.isHomeOpen() && !conversation() && searchState.shownChannel && !win.classList.contains('chat-closed')) {
      const r = shownRoomId()
      if (searchState.manualUnreadChannel === searchState.shownChannel || (r && roomIsNew(net.base, r)) || tagCount(searchState.shownChannel) > 0) {
        event.preventDefault()
        searchState.manualUnreadChannel = null
        searchState.newBanner = null
        searchState.newSince = null
        net.markRead(searchState.shownChannel, Number.MAX_SAFE_INTEGER) // clamped server-side to latest message id
        readTags(searchState.shownChannel)
        paint()
        return
      }
    }
  }
  if (!event.code) return
  const toggle = event.repeat ? null : actionFor(toggleBinds, chordOf(event.code, heldOf(event)))
  if (toggle && tapAllowed(toggle)) { event.preventDefault(); runToggle(toggle); return }
  if (event.code === binding?.code && !typing()) {
    if (!event.repeat) talk(true)
    return
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !writingHere() && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault()
    if (event.key === 'ArrowLeft') history.back()
    else history.forward()
    return
  }
  if ((event.key === 'PageUp' || event.key === 'PageDown') && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && conversationInFront()) {
    // A page of the conversation last touched, even while writing in it: 85 % of what is in view, so the last lines stay in sight.
    const { lines, say } = touchedView()
    if ((!writingHere() || document.activeElement === say.field) && lines.checkVisibility() && lines.scrollHeight > lines.clientHeight) {
      event.preventDefault()
      lines.scrollBy({ top: (event.key === 'PageUp' ? -0.85 : 0.85) * lines.clientHeight })
      return
    }
  }
  // Magnetic desktop focus: typing a printable key with the keyboard nowhere writes to the conversation last touched, a
  // bubble as well as Messages. Never hijack held toggle shortcuts (e.g. holding bare `M` mute key) or push-to-talk keys.
  const boundToggleHere = actionFor(toggleBinds, chordOf(event.code, heldOf(event)))
  if (thumb || event.repeat || boundToggleHere || event.code === binding?.code || event.defaultPrevented) return
  if (event.ctrlKey || event.metaKey || event.altKey || writingHere() || !conversationInFront()) return
  const { say } = touchedView()
  const onButton = document.activeElement?.matches('button, a, [role="button"], [role="tab"]')
  if (event.key === 'Enter' && !event.shiftKey && !onButton && filesWait(say) && say.field.checkVisibility()) {
    // Files wait there and nothing else has the keyboard: it goes back to them. Only Enter in the bar sends.
    event.preventDefault()
    say.field.focus()
  } else if (event.key.length === 1 && !(event.key === ' ' && onButton) && !say.field.disabled && !say.field.readOnly && say.field.checkVisibility()) say.field.focus()
})
document.addEventListener('keyup', (event) => {
  if (!event.code) return
  if (keysState.capturingToggle && modOf(event.code)) { event.preventDefault(); bindToggle(keysState.capturingToggle, { code: chordOf(event.code, heldOf(event)), label: chordLabel(event) }); return }
  if (event.code === binding?.code) talk(false)
})
const suppressedMouseNavUp = new Set<number>()
document.addEventListener('mousedown', (event) => {
  if (event.button !== 3 && event.button !== 4) return
  const code = event.button === 3 ? 'Mouse4' : 'Mouse5'
  const label = event.button === 3 ? tr('Souris 4', 'Mouse 4') : tr('Souris 5', 'Mouse 5')
  if (keysState.capturingToggle) {
    event.preventDefault()
    suppressedMouseNavUp.add(event.button)
    const chord = chordOf(code, heldOf(event))
    bindToggle(keysState.capturingToggle, { code: chord, label: labelChord(split(chord).mods, label, lang, onMac) })
    return
  }
  if (keysState.capturing) {
    event.preventDefault()
    suppressedMouseNavUp.add(event.button)
    bind({ code, label })
    return
  }
  const toggle = actionFor(toggleBinds, chordOf(code, heldOf(event)))
  if (toggle && tapAllowed(toggle)) {
    event.preventDefault()
    suppressedMouseNavUp.add(event.button)
    runToggle(toggle)
    return
  }
  if (binding?.code === code) {
    event.preventDefault()
    suppressedMouseNavUp.add(event.button)
    talk(true)
  }
})
document.addEventListener('mouseup', (event) => {
  if (event.button !== 3 && event.button !== 4) return
  const code = event.button === 3 ? 'Mouse4' : 'Mouse5'
  const wasSuppressed = suppressedMouseNavUp.delete(event.button)
  const isPtt = binding?.code === code
  const isToggle = Boolean(actionFor(toggleBinds, chordOf(code, heldOf(event))))
  if (wasSuppressed || isPtt || isToggle) event.preventDefault()
  if (isPtt) talk(false)
})
addEventListener('blur', () => { suppressedMouseNavUp.clear(); talk(false) })
