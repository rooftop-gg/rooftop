/** Settings: voice. */
import { SCREEN_FPS, sizeLabel } from '../../../../shared/screen-quality'
import type { ToggleAction } from '../../../../shared/hotkeys'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { t } from '../../words'
import { act, make, voice } from '../core'
import '../shell'
import {
  binding, bindToggle, card, deviceSelect, keysState, kw, paintControls, paintLines, paintPeople, recorder,
  recUi, runMeters, segmented, setRow, settingsControlsState, showPermissionBlockedToast, slider, switchRow, thumb,
  toggleBinds, tr,
} from '../index'

export function voiceCards(again: () => void): HTMLElement[] {
  const talkAgain = (): void => { again(); paintPeople(); paintLines(); paintControls() }
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1)
  const ptt = voice.settings.mode === 'ptt'
  const autoSens = voice.settings.autoSensitivity !== false
  const mic = kw(card({ icon: 'mic', title: t.groupMic }, kw(setRow(t.device, '', deviceSelect('input')), 'micro mic microphone input entree peripherique device')), 'micro mic microphone input entree voix voice')
  // Live mic meter + optional manual threshold (hidden while Auto sensitivity is ON)
  const test = make('div', 'mictest')
  const bar = make('div', 'meter')
  bar.append(make('i'))
  test.append(bar)
  if (!ptt && !isIos && !autoSens) {
    const gate = make('input')
    gate.type = 'range'; gate.min = '-70'; gate.max = '-20'; gate.value = String(voice.settings.gate); gate.id = 'gate'
    gate.title = t.threshold
    gate.setAttribute('aria-label', t.threshold)
    const shade = (): void => gate.style.setProperty('--fill', `${((Number(gate.value) + 70) / 50) * 100}%`)
    shade()
    gate.addEventListener('input', () => { shade(); void voice.setSettings({ gate: Number(gate.value) }) })
    test.append(gate)
  }
  const inLiveCall = Boolean(voice.channel || voice.call)
  const micActive = settingsControlsState.micTesting || inLiveCall
  const line = make('span', 'micline', voice.listening ? t.noMicFound : micActive ? t.meterLine : t.micTestIdle)
  line.id = 'micline'
  const acts = make('div', 'acts')
  if (!inLiveCall) {
    const testBtn = act(settingsControlsState.micTesting ? t.micTestStop : t.micTestStart, false, () => {
      settingsControlsState.micTesting = !settingsControlsState.micTesting
      if (!settingsControlsState.micTesting) {
        if (settingsControlsState.hearing) { settingsControlsState.hearing = false; voice.hearSelf(false) }
        void voice.checkMic(false)
      }
      runMeters()
      again()
    })
    testBtn.id = 'mictestbtn'
    testBtn.classList.toggle('on', settingsControlsState.micTesting)
    acts.append(testBtn)
  }
  const hear = act(settingsControlsState.hearing ? t.stopHearing : t.hearMe, false, () => {
    settingsControlsState.hearing = !settingsControlsState.hearing
    if (settingsControlsState.hearing && !inLiveCall) {
      settingsControlsState.micTesting = true
      runMeters()
    }
    voice.hearSelf(settingsControlsState.hearing)
    again()
  })
  hear.classList.toggle('on', settingsControlsState.hearing)
  acts.append(hear)
  const under = make('div', 'micfoot')
  under.append(line, acts)
  mic.append(test, under)
  mic.append(kw(setRow(t.toTalk, '', segmented([
    { label: t.freeVoice, on: !ptt, pick: () => { keysState.capturing = false; void voice.setSettings({ mode: 'voice' }); talkAgain() } },
    { label: thumb ? t.holdButton : t.pushToTalk, on: ptt, pick: () => { void voice.setSettings({ mode: 'ptt' }); talkAgain() } },
  ])), 'ptt push to talk appuyer parler voix libre vad mode micro mic'))
  const ptm = !ptt && !!voice.settings.pushToMute
  if (!ptt) {
    mic.append(kw(switchRow(tr('Maintenir pour couper le micro', 'Push-to-Mute'),
      tr('Coupe temporairement le micro pendant l’appui en mode voix libre.', 'Temporarily mutes your mic while held (in Open Mic mode).'),
      ptm, on => {
        keysState.capturing = false
        void voice.setSettings({ pushToMute: on })
        talkAgain()
      }), 'ptm push to mute couper micro'))
  }
  if ((ptt || ptm) && !thumb) {
    const key = textButton(keysState.capturing ? 'keycap waiting b b-soft b-sm' : 'keycap b b-soft b-sm', keysState.capturing ? t.pressKey : binding ? binding.label : t.noKey, () => { keysState.capturing = true; keysState.capturingToggle = null; talkAgain() })
    key.title = t.changeKey
    mic.append(kw(setRow(ptm ? tr('Touche pour couper le micro', 'Push-to-Mute key') : t.yourKey, t.windowOnly, key), 'touche raccourci hotkey shortcut keybind ptt ptm push to talk mute'))
  }
  if (ptt) {
    const releaseVal = Math.max(0, Math.min(2000, Math.round(voice.settings.pttReleaseMs ?? 200)))
    const releaseWrap = make('div', 'range-row')
    const releaseIn = make('input', 'range') as HTMLInputElement
    releaseIn.type = 'range'
    releaseIn.min = '0'
    releaseIn.max = '2000'
    releaseIn.step = '50'
    releaseIn.value = String(releaseVal)
    const releaseOut = make('span', 'range-val', `${releaseVal} ms`)
    releaseIn.addEventListener('input', () => {
      const nextMs = Math.max(0, Math.min(2000, Number(releaseIn.value) || 0))
      releaseOut.textContent = `${nextMs} ms`
      void voice.setSettings({ pttReleaseMs: nextMs })
    })
    releaseWrap.append(releaseIn, releaseOut)
    mic.append(kw(
      setRow(
        tr('Délai de relâchement PTT (ms)', 'PTT release delay (ms)'),
        tr('Garde le micro ouvert brièvement après relâchement de la touche.', 'Keeps the mic open briefly after releasing the key.'),
        releaseWrap,
      ),
      'delai relachement release delay ptt push to talk ms micro',
    ))
  }
  if (!ptt && !isIos) {
    mic.append(kw(switchRow(t.autoSensitivity, t.autoSensitivityAbout, autoSens, (on) => { void voice.setSettings({ autoSensitivity: on }); again() }), 'sensibilite sensitivity auto seuil gate vad micro mic'))
  }
  if (isIos) {
    const iosNoise = voice.settings.noise === 'off' ? 'off' : 'browser'
    mic.append(kw(setRow(t.groupNoise, iosNoise === 'off' ? t.noiseOffAbout : t.noiseStandardAbout, segmented([
      { label: t.noiseStandard, on: iosNoise === 'browser', pick: () => { void voice.setSettings({ noise: 'browser' }); again() } },
      { label: t.noiseOff, on: iosNoise === 'off', pick: () => { void voice.setSettings({ noise: 'off' }); again() } },
    ])), 'bruit noise krisp ia ai suppression filtre micro mic'))
  } else {
    const noiseHint = voice.settings.noise === 'ai' ? t.noiseAiAbout : voice.settings.noise === 'browser' ? t.noiseStandardAbout : t.noiseOffAbout
    mic.append(kw(setRow(t.groupNoise, noiseHint, segmented([
      { label: t.noiseAiShort, on: voice.settings.noise === 'ai', pick: () => { void voice.setSettings({ noise: 'ai' }); again() } },
      { label: t.noiseStandard, on: voice.settings.noise === 'browser', pick: () => { void voice.setSettings({ noise: 'browser' }); again() } },
      { label: t.noiseOff, on: voice.settings.noise === 'off', pick: () => { void voice.setSettings({ noise: 'off' }); again() } },
    ])), 'bruit noise krisp ia ai rnnoise suppression filtre micro mic'))
    if (voice.noiseTrouble) mic.append(make('p', 'bad', voice.noiseTrouble === 'overload' ? t.noiseOverload : t.noiseFailed))
  }

  // The mic and headset shortcuts: a chord each, the same in both sizes. Not on a phone, which has no keyboard.
  const toggleKey = (action: ToggleAction): HTMLElement => {
    const bound = toggleBinds[action]
    const waiting = keysState.capturingToggle === action
    const cell = make('div', 'keys-cell')
    const key = make('button', waiting ? 'keycap waiting b b-soft b-sm' : 'keycap b b-soft b-sm', waiting ? t.pressKey : bound ? bound.label : t.noKey)
    key.type = 'button'
    key.title = t.changeKey
    key.dataset.toggle = action
    key.setAttribute('aria-label', `${action === 'mute' ? t.micKey : t.deafenKey} : ${waiting ? t.pressKey : bound ? bound.label : t.noKey}`)
    key.addEventListener('click', () => { keysState.capturingToggle = action; keysState.toggleRefused = null; keysState.toggleMoved = null; keysState.capturing = false; talkAgain() })
    cell.append(key)
    if (bound && !waiting) {
      const clear = act(t.clearKey, false, () => bindToggle(action, null))
      clear.classList.add('b-sm')
      cell.append(clear)
    }
    return cell
  }
  const toggleAbout = (action: ToggleAction): string =>
    // One line each, whatever it says, so nothing below moves while a key is chosen.
    keysState.toggleRefused === action ? t.keyTaken : keysState.toggleMoved === action ? t.keyMoved(action === 'mute' ? t.deafenKey : t.micKey) : keysState.capturingToggle === action ? t.keysCombo
      : action === 'mute' ? t.micKeyAbout : t.deafenKeyAbout
  const keysCard = thumb ? null : kw(card({ icon: 'keyboard', title: t.shortcutsWeb },
    kw(setRow(t.micKey, toggleAbout('mute'), toggleKey('mute')), 'raccourci hotkey shortcut mute muet micro mic'),
    kw(setRow(t.deafenKey, toggleAbout('deafen'), toggleKey('deafen')), 'raccourci hotkey shortcut sourd sourdine casque deafen'),
  ), 'raccourci raccourcis hotkey shortcut keybind touche mute muet sourd casque deafen')
  const hear2 = kw(card({ icon: 'headphones', title: t.groupHear },
    voice.canChooseOutput && kw(setRow(t.output, '', deviceSelect('output')), 'sortie output casque speaker haut parleur ecouteur'),
    kw(setRow(t.voicesVolume, '', slider('voices', 0, 100, Math.round(voice.settings.volume * 100), (value) => `${value} %`, (value) => void voice.setSettings({ volume: value / 100 }))), 'volume voix audio son niveau loudness'),
  ), 'sortie output casque speaker haut parleur volume voix audio')

  // Camera settings card (device picker, quality, mirror toggle, live preview test)
  const camCard = kw(card({ icon: 'video', title: t.camGroup },
    kw(setRow(t.camDevice, '', deviceSelect('camera')), 'camera webcam cam video peripherique'),
    kw(setRow(t.camQuality, '', segmented([
      { label: t.camQuality360, on: voice.settings.camQuality === '360', pick: () => { void voice.setSettings({ camQuality: '360' }); again() } },
      { label: t.camQuality720, on: voice.settings.camQuality === '720', pick: () => { void voice.setSettings({ camQuality: '720' }); again() } },
      { label: t.camQuality1080, on: voice.settings.camQuality === '1080', pick: () => { void voice.setSettings({ camQuality: '1080' }); again() } },
    ])), 'camera webcam qualite resolution 360p 720p 1080p'),
    kw(switchRow(t.camMirror, '', voice.settings.camMirror, (on) => { void voice.setSettings({ camMirror: on }); again() }), 'camera webcam miroir mirror flip'),
    kw(switchRow(t.camBgBlur, '', !!voice.settings.camBgBlur, (on) => { void voice.setSettings({ camBgBlur: on }).then(() => again()) }), 'camera webcam flou arriere plan background blur bokeh'),
  ), 'camera webcam cam video miroir mirror flou blur')
  const camTestBox = make('div', 'cam-preview-wrap')
  if (settingsControlsState.camTesting) {
    const prev = make('video', `cam-preview-video${voice.settings.camMirror ? ' mirrored' : ''}`) as HTMLVideoElement
    prev.muted = true
    prev.playsInline = true
    prev.autoplay = true
    camTestBox.append(prev)
    void voice.previewCamera(true).then((stream) => {
      if (!prev.isConnected) return
      if (stream) { prev.srcObject = stream; void prev.play().catch(() => undefined) }
    }).catch(() => {
      settingsControlsState.camTesting = false
      showPermissionBlockedToast('camera')
      again()
    })
  }
  const camTestBtn = act(settingsControlsState.camTesting ? t.camTestStop : t.camTest, false, async () => {
    settingsControlsState.camTesting = !settingsControlsState.camTesting
    if (!settingsControlsState.camTesting) await voice.previewCamera(false)
    again()
  })
  camTestBtn.classList.toggle('on', settingsControlsState.camTesting)
  camTestBox.append(camTestBtn)
  camCard.append(camTestBox)

  // Meeting Recording & Instant Moment Clips card
  const recSt = recorder.state
  const vMaxSec = Math.round(recSt.memoryTier.longestMs / 1000)
  const vMaxMb = Math.round(recSt.memoryTier.budgetBytes / (1024 * 1024))
  const vClipsCapHint = tr(
    'Désactivé par défaut. Tampon local sans réencodage (max {0} s · {1} Mo RAM) sur tes partages et ceux que tu regardes.',
    'Off by default. Local zero-transcode buffer (max {0} s · {1} MB RAM) for your shares and streams you watch.',
  ).replace('{0}', String(vMaxSec)).replace('{1}', String(vMaxMb))
  const recCard = recSt.supported && kw(card({ icon: 'film', title: t.recMenu },
    switchRow(t.clipBufferOn, t.clipBufferAbout, recSt.clipArmed, (on) => { recorder.setClipArmed(on); again() }),
    switchRow(
      tr('Clips vidéo des partages d\'écran', 'Screen share video clips'),
      vClipsCapHint,
      recSt.videoClipsEnabled,
      (on) => { recorder.setVideoClipsEnabled(on); again() },
    ),
    ...(recSt.videoClipsEnabled ? [
      switchRow(
        tr('Autoriser les clips vidéo en appel chiffré (E2EE)', 'Allow video clips in encrypted (E2EE) calls'),
        tr('Désactivé par défaut : aucune image n\'est gardée en RAM durant un appel E2EE tant que tu ne l\'actives pas.', 'Off by default: no video frames are buffered during E2EE calls unless you enable this.'),
        recSt.videoClipsInE2ee,
        (on) => { recorder.setVideoClipsInE2ee(on); again() },
      ),
    ] : []),
    switchRow(
      tr('Autoriser ma voix et mon partage dans les enregistrements et clips', 'Allow my voice and screen share in recordings and clips'),
      tr('Si désactivé, votre voix et votre partage d\'écran sont exclus des enregistrements et clips des autres membres.', 'When off, your voice and screen share are excluded from other members\' recordings and clips.'),
      voice.allowVoiceInClips,
      (on) => { voice.setAllowVoiceInClips(on); again() },
    ),
    setRow(t.clipWindow, '', segmented([
      { label: t.clipSec(15), on: recSt.clipWindowSec === 15, pick: () => { recorder.setClipWindow(15); again() } },
      { label: t.clipSec(30), on: recSt.clipWindowSec === 30, pick: () => { recorder.setClipWindow(30); again() } },
      { label: t.clipSec(60), on: recSt.clipWindowSec === 60, pick: () => { recorder.setClipWindow(60); again() } },
    ])),
    setRow(t.clipLibrary, '', act(t.clipLibrary, false, () => void recUi.openLibrary())),
  ), 'clip clips enregistrement record recording instant moment replay')

  // Compact segmented stream quality picker (instead of a sprawling multi-paragraph card)
  const canShare = !!navigator.mediaDevices?.getDisplayMedia
  const shareNow = voice.screenChoice()
  const shareFit = voice.screenRecommended()
  const screen = canShare && kw(card({ icon: 'screen-share', title: t.groupScreen },
    setRow(t.screenSize, t.screenSizeAbout, segmented(voice.screenSizes().map((size) => ({ label: size === shareFit.size ? t.screenRecommended(sizeLabel(size)) : sizeLabel(size), on: shareNow.size === size, pick: () => { void voice.setSettings({ screenSize: size }); again() } })))),
    setRow(t.screenFps, '', segmented(SCREEN_FPS.map((fps) => ({ label: fps === shareFit.fps ? t.screenRecommended(t.screenFpsN(fps)) : t.screenFpsN(fps), on: shareNow.fps === fps, pick: () => { void voice.setSettings({ screenFps: fps }); again() } })))),
  ), 'partage ecran screen share stream streaming qualite resolution fps 720p 1080p 1440p 2160p 4k 30fps 60fps 120fps')

  // Technical audio overrides tucked cleanly inside a collapsible disclosure (closed by default)
  const adv = kw(make('details', 'sbox sadv') as HTMLDetailsElement, 'avance advanced audio echo annulation cancellation gain automatique agc micro mic haut parleur speaker')
  adv.open = settingsControlsState.audioAdvancedOpen
  adv.addEventListener('toggle', () => { settingsControlsState.audioAdvancedOpen = adv.open })
  const sum = make('summary', 'sadv-sum')
  sum.append(make('span', '', t.audioAdvanced), make('i', 'sadv-chev'))
  sum.lastElementChild!.innerHTML = icon('chevron-down')
  const advBody = make('div', 'sadv-body')
  advBody.append(
    kw(switchRow(t.speakers, t.echoAbout, voice.settings.echo, (on) => void voice.setSettings({ echo: on })), 'echo annulation cancellation haut parleur speaker'),
    kw(switchRow(t.gain, t.gainAbout, voice.settings.gain, (on) => void voice.setSettings({ gain: on })), 'gain automatique agc volume micro mic'),
  )
  adv.append(sum, advBody)

  return [mic, ...(keysCard ? [keysCard] : []), hear2, camCard, ...(recCard ? [recCard] : []), ...(screen ? [screen] : []), adv]
}
