/** The voice buttons under the people. */
import { icon } from '../../icons'
import { t } from '../../words'
import { win } from '../../scene'
import { $, make, voice } from '../core'
import '../shell'
import {
  binding, boardFor, boardMode, mayWizzCall, navigationState, recorder, recUi, syncDockMenuButtons, talksHere,
  thumb, toggleBinds, tr, wizzKey, wizzRests,
} from '../index'

// ---- the buttons under the people

/** An icon and a word on a button, touched only when they change: a press must find the same button when it ends. */
function label(button: HTMLElement, name: string, text: string): void {
  const shown = `${name}|${text}`
  if (button.dataset.shown === shown) return
  button.dataset.shown = shown
  button.innerHTML = icon(name)
  // No word, no empty box beside the icon: it would push it off the middle.
  if (text) button.append(make('span', '', text))
}
/** A button that shows an icon only: its word is what a tooltip and a screen reader say. */
export function iconButton(button: HTMLElement, name: string, says: string, text = ''): void {
  label(button, name, text)
  button.title = says
  button.setAttribute('aria-label', says)
}

export function paintControls(): void {
  const mic = $('#mic'), head = $('#head')
  const away = !talksHere()
  const inActiveCall = !!(voice.channel || voice.call)
  const silent = inActiveCall
    ? (away || voice.listening || voice.pushMuted || voice.muted || voice.deafened)
    : (away || !navigationState.micOn || navigationState.headOff)
  const why = t.afkMic
  const pttMode = voice.settings.mode === 'ptt'
  const ptmMode = !pttMode && voice.settings.pushToMute
  const micLabel = ptmMode && (thumb || binding)
    ? tr('Maintenir pour couper le micro', 'Push-to-Mute') + (!thumb && binding ? ' (' + binding.label + ')' : '')
    : pttMode && binding && !thumb ? t.key(binding.label) : toggleBinds.mute ? `${t.mic} (${toggleBinds.mute.label})` : t.mic
  mic.classList.toggle('off', silent)
  mic.classList.toggle('ptt', pttMode)
  mic.classList.toggle('connecting', inActiveCall && (voice.micOpening || voice.mediaState !== 'connected'))
  // A thumb has no tooltip and the mic is what it holds down: on a touch screen its word stays.
  const micTip = away ? why : voice.listening ? t.noMic : micLabel
  iconButton(mic, silent ? 'mic-off' : 'mic', micTip, thumb ? (away ? why : pttMode ? t.holdToTalk : t.mic) : '')
  head.classList.toggle('off', voice.deafened)
  iconButton(head, voice.deafened ? 'headphone-off' : 'headphones', toggleBinds.deafen && !thumb ? `${t.headset} (${toggleBinds.deafen.label})` : t.headset)
  const canPublishHere = inActiveCall && (!voice.channel || talksHere())
  const cam = $('#cam')
  cam.hidden = !canPublishHere || !navigator.mediaDevices?.getUserMedia
  cam.classList.toggle('on', voice.camera)
  cam.setAttribute('aria-pressed', String(voice.camera))
  iconButton(cam, voice.camera ? 'video' : 'video-off', voice.camera ? t.camOff : t.camOn)

  const share = $('#share')
  // A phone watches: only a computer has a screen to give.
  share.hidden = thumb || !canPublishHere || !navigator.mediaDevices?.getDisplayMedia
  share.classList.toggle('on', voice.sharing)
  iconButton(share, voice.sharing ? 'screen-share-off' : 'screen-share', voice.sharing ? t.unshare : t.share)
  const shareSwitch = $<HTMLButtonElement>('#shareswitch')
  shareSwitch.hidden = share.hidden || !voice.sharing
  shareSwitch.disabled = voice.switching
  shareSwitch.classList.toggle('busy', voice.switching)
  if (!shareSwitch.hidden) iconButton(shareSwitch, 'app-window', voice.switching ? t.shareSwitching : t.shareSwitch)

  const recSt = recorder.state
  if (navigationState.hushedRoom && navigationState.hushedRoom !== voice.channel) navigationState.hushedRoom = null
  if (navigationState.serverDeafenedRoom && navigationState.serverDeafenedRoom !== voice.channel) {
    navigationState.serverDeafenedRoom = null
    voice.setServerDeafened(false)
  }
  const soundOpen = boardMode === 'sound' && !boardFor
  const canDockSound = inActiveCall && !!(voice.call || (voice.channel && talksHere()))
  const dockSoundBtn = $('#docksound')
  dockSoundBtn.hidden = !canDockSound
  dockSoundBtn.classList.toggle('on', soundOpen)
  dockSoundBtn.setAttribute('aria-pressed', String(soundOpen))
  iconButton(dockSoundBtn, 'music', t.soundbox)
  const dockWizzBtn = document.getElementById('dockwizz') as HTMLButtonElement | null
  if (dockWizzBtn) {
    const canWizz = inActiveCall && !voice.call && mayWizzCall()
    const wizzResting = Date.now() < (wizzRests.get(wizzKey()) ?? 0)
    dockWizzBtn.hidden = !canWizz
    dockWizzBtn.disabled = !canWizz || wizzResting
    iconButton(dockWizzBtn, 'zap', t.wizzSend)
  }
  const hasAnyTool = inActiveCall && (
    canDockSound ||
    mayWizzCall() ||
    recSt.supported
  )
  const toolsBtn = $('#docktools')
  toolsBtn.hidden = !hasAnyTool
  const toolsActive = !recSt.recording && recSt.clipArmed
  toolsBtn.classList.toggle('recording', recSt.recording)
  toolsBtn.classList.toggle('on', toolsActive)
  toolsBtn.classList.toggle('has-dot', recSt.recording || recSt.clipArmed)
  toolsBtn.setAttribute('aria-haspopup', 'menu')
  const toolsTitle = recSt.recording
    ? `${t.dockTools} · ${t.recLive}`
    : recSt.clipArmed
      ? `${t.dockTools} · ${t.clipArmed}`
      : t.dockTools
  iconButton(toolsBtn, 'sliders', toolsTitle)
  $('#micmore').setAttribute('aria-haspopup', 'menu')
  $('#headmore').setAttribute('aria-haspopup', 'menu')
  syncDockMenuButtons()
  iconButton($('#leave'), 'hang-up', voice.call ? t.hangUp : t.leave)
  recUi.paintHud()
}

/** Nothing moves except who talks, while the window is behind something else. */
export function settle(): void {
  win.classList.toggle('calm', !document.hasFocus())
}
addEventListener('focus', settle)
addEventListener('blur', settle)
