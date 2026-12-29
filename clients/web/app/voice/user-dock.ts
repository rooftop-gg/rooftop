import { VOICE_MLS_SUITE } from '../../../../shared/mls'
/** The user dock at the bottom left. */
import { baseKey } from '../../spaces'
import { icon } from '../../icons'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { kept, make, net, voice, voiceNet } from '../core'
import { shell } from '../shell'
import {
  activeVoiceTimerStart, boardFor, boardMode, closeBoard, closeMenu, dockCamMenu, dockHeadMenu, dockMicMenu, dockToolsMenu, face, home,
  iconButton, leaveRoomVoice, linkMs, linkStats, mayWizzCall, me, menu, myPhoto, myStatus, myStatusLine, navigationState, openBoard,
  openConnectionInfoMenu, openDm, openSettingsAt, openSpace, openStatusMenu, paint, recorder, roomPeopleState,
  searchState, setTab, sidebarState, stampVoiceTimer, startShare, toggleCamera, toggleHeadControl, toggleMicControl, tr, triggerDockWizz,
  wizzKey, wizzRests,
} from '../index'

export function buildUserDock(): HTMLElement {
  const self = me()
  const myName = self?.name ?? kept.get('rooftop.name') ?? ''
  const st = myStatus()
  const myPic = myPhoto()
  const inVoice = !!(voice.channel || voice.call)
  const micShownOff = inVoice ? (voice.listening || voice.pushMuted || voice.muted || voice.deafened) : !navigationState.micOn
  const headShownOff = inVoice ? voice.deafened : navigationState.headOff
  const dock = make('div', 'udock')

  if (inVoice) {
    const liveRoom = voiceNet.channels.find(c => c.id === voice.channel) ?? net.channels.find(c => c.id === voice.channel)
    const vcName = voice.call
      ? (home.friends.get(voice.call)?.name ?? tr('Appel', 'Call'))
      : liveRoom ? liveRoom.name : tr('Salon vocal', 'Voice')
    const srvName = voice.call
      ? tr('Appel privé', 'Direct call')
      : (voiceNet.info?.name ?? net.info?.name ?? 'Rooftop')
    const mediaState = !voice.call && voiceNet.status !== 'online' ? 'reconnecting' : voice.mediaState
    const pending = mediaState === 'connecting' || mediaState === 'reconnecting'
    const ms = linkStats?.ms ?? linkMs
    const lost = linkStats?.lost ?? null
    const tone = pending ? 'warn' : ((lost !== null && lost >= 5) || (ms !== null && ms >= 220)) ? 'bad' : ((lost !== null && lost >= 1.5) || (ms !== null && ms >= 110)) ? 'warn' : 'ok'

    const vcard = make('div', 'udock-voice')
    const vtop = make('div', 'udock-vtop')
    const vinfo = make('div', 'udock-vinfo')

    const e2ee = voice.e2ee
    const e2eeUnavailable = e2ee.status === 'warning' && e2ee.warningReason === 'e2ee_unavailable'
    const e2eeGated = e2ee.status === 'negotiating' || (e2ee.status === 'warning' && e2ee.warningReason === 'downgrade_blocked')
    const e2eeTone = e2ee.status === 'warning'
      ? (e2ee.warningReason === 'ghost_peer' ? 'bad' : 'warn')
      : 'ok'
    const e2eeShield = e2ee.status === 'active' || (e2ee.status === 'warning' && !e2eeUnavailable)
      ? `<span class="udock-e2ee-ic ${e2eeTone}">${icon('shield')}</span>`
      : ''
    const connTone = (e2eeUnavailable || e2eeGated) && tone === 'ok' ? 'warn' : tone
    const connBtn = make('button', `go udock-conn-btn ${connTone}`) as HTMLButtonElement
    connBtn.type = 'button'
    connBtn.title = e2eeUnavailable
      ? tr('Infos de connexion · E2EE requis (audio bloqué dans ce navigateur)', 'Connection info · E2EE required (audio blocked in this browser)')
      : e2eeGated
        ? tr('Infos de connexion · Négociation E2EE en cours (audio en attente)', 'Connection info · Negotiating E2EE (audio gated)')
        : e2ee.status === 'active'
          ? (e2ee.suite === VOICE_MLS_SUITE
            ? tr('Infos de connexion · E2EE post-quantique actif', 'Connection info · Post-quantum E2EE active')
            : tr('Infos de connexion · E2EE actif', 'Connection info · E2EE active'))
          : tr('Infos de connexion', 'Connection info')
    connBtn.innerHTML = `${icon('audio-lines')}${e2eeShield}<span></span>`
    connBtn.lastElementChild!.textContent = mediaState === 'connecting'
      ? tr('Connexion vocale…', 'Connecting voice…')
      : mediaState === 'reconnecting'
        ? tr('Reconnexion…', 'Reconnecting…')
        : e2eeUnavailable
          ? tr('E2EE requis (bloqué)', 'E2EE required (blocked)')
          : e2ee.status === 'negotiating'
            ? tr('Chiffrement E2EE…', 'Encrypting E2EE…')
            : e2eeGated
              ? tr('E2EE en attente…', 'E2EE pending…')
              : ms !== null
                ? `${tr('Voix connectée', 'Voice connected')} (${ms} ms)`
                : tr('Voix connectée', 'Voice connected')
    connBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      openConnectionInfoMenu(connBtn)
    })

    const subRow = make('div', 'udock-vsub')
    const retBtn = make('button', 'go udock-return', `${vcName} · ${srvName}`) as HTMLButtonElement
    retBtn.type = 'button'
    retBtn.title = tr('Revenir au salon vocal', 'Return to voice channel')
    retBtn.addEventListener('click', () => {
      if (voice.call) { shell.closeHome(); openDm(voice.call) }
      else if (voice.channel) {
        searchState.readRoom = null
        roomPeopleState.browseHall = false
        if (voiceNet.base && baseKey(voiceNet.base) !== baseKey(net.base)) openSpace(voiceNet.base)
        // From Messages too: the room is on the community tab, as the old banner's « Revenir » did.
        else { shell.closeHome(); setTab('community'); paint() }
      }
    })
    const timerEl = make('span', `udock-timer ${tone}`)
    timerEl.dataset.feature = 'dock.voice_timer'
    timerEl.title = tr('Durée de la session vocale', 'Voice session duration')
    stampVoiceTimer(timerEl, activeVoiceTimerStart())
    subRow.append(retBtn, timerEl)
    vinfo.append(connBtn, subRow)

    const bLeave = make('button', 'b b-icon udock-leave') as HTMLButtonElement
    bLeave.dataset.feature = 'dock.leave'
    bLeave.type = 'button'
    iconButton(bLeave, 'hang-up', tr('Quitter le vocal', 'Disconnect'))
    bLeave.addEventListener('click', () => { if (voice.call) voice.leave(); else leaveRoomVoice() })
    vtop.append(vinfo, bLeave)

    const qacts = make('div', 'udock-qacts')
    const bCam = make('button', `b b-icon udock-qbtn${voice.camera ? ' on' : ''}`) as HTMLButtonElement
    bCam.dataset.feature = 'dock.camera'
    bCam.type = 'button'
    iconButton(bCam, voice.camera ? 'video' : 'video-off', voice.camera ? t.camOff : t.camOn)
    bCam.addEventListener('click', () => void toggleCamera())
    bCam.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); dockCamMenu(bCam) })

    const bShare = make('button', `b b-icon udock-qbtn${voice.sharing ? ' on' : ''}`) as HTMLButtonElement
    bShare.dataset.feature = 'dock.screen_share'
    bShare.type = 'button'
    iconButton(bShare, voice.sharing ? 'screen-share-off' : 'screen-share', voice.sharing ? tr('Arrêter le partage', 'Stop sharing') : tr('Partager l\'écran', 'Share screen'))
    bShare.addEventListener('click', () => { if (voice.sharing) voice.unshare(); else startShare() })

    const sfxOpen = boardMode === 'sound' && !boardFor
    const bSfx = make('button', `b b-icon udock-qbtn udock-sfx${sfxOpen ? ' accent' : ''}`) as HTMLButtonElement
    bSfx.dataset.feature = 'dock.soundbox'
    bSfx.type = 'button'
    iconButton(bSfx, 'music', tr('Soundbox', 'Soundbox'))
    bSfx.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (boardMode === 'sound' && !boardFor) closeBoard()
      else openBoard('sound', 0, bSfx)
    })

    const canWizz = mayWizzCall()
    const wizzResting = Date.now() < (wizzRests.get(wizzKey()) ?? 0)
    const bWizz = make('button', 'b b-icon udock-qbtn udock-wizz') as HTMLButtonElement
    bWizz.dataset.feature = 'dock.wizz'
    bWizz.type = 'button'
    bWizz.disabled = !canWizz || wizzResting
    iconButton(bWizz, 'zap', t.wizzSend)
    bWizz.addEventListener('click', (ev) => {
      ev.stopPropagation()
      triggerDockWizz()
    })

    const isRec = recorder.state.recording
    // Armed clips light the button, as the old dock did: the toast alone is gone in two seconds.
    const clipArmed = !isRec && recorder.state.clipArmed
    const bTools = make('button', `b b-icon udock-qbtn${isRec ? ' rec' : clipArmed ? ' on' : ''}`) as HTMLButtonElement
    bTools.dataset.feature = 'dock.tools'
    bTools.type = 'button'
    iconButton(bTools, 'sliders', isRec ? `${t.dockTools} · ${t.recLive}` : clipArmed ? `${t.dockTools} · ${t.clipArmed}` : t.dockTools)
    bTools.addEventListener('click', (ev) => { ev.stopPropagation(); dockToolsMenu(bTools) })

    qacts.append(bCam, bShare, bSfx, ...(canWizz ? [bWizz] : []), bTools)
    vcard.append(vtop, qacts)
    dock.append(vcard)
  }

  const bar = make('div', 'udock-bar')
  const profBtn = make('button', `go udock-profile${menu.open && menu.tag === 'status' ? ' on' : ''}`) as HTMLButtonElement
  profBtn.type = 'button'
  profBtn.title = myName || 'Rooftop'
  const ava = make('span', 'cb-ava cb-ava-sm udock-ava')
  ava.dataset.status = st
  ava.append(face(myName || '?', myPic, 'round'), make('i', 'cb-dot'))
  const meta = make('span', 'udock-meta')
  const subText = myStatusLine()
  profBtn.setAttribute('aria-label', `${myName || 'Rooftop'} — ${subText}`)
  meta.append(make('span', 'udock-name', myName || 'Rooftop'), make('span', 'udock-sub', subText))
  profBtn.append(ava, meta)
  profBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    if (menu.open && menu.tag === 'status') closeMenu()
    else openStatusMenu(profBtn, true)
  })
  // A right click opens the same menu, as one expects of one's own name.
  profBtn.addEventListener('contextmenu', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    if (menu.open && menu.tag === 'status') closeMenu()
    else openStatusMenu(profBtn, true)
  })

  const ctrls = make('div', 'udock-ctrls')

  const micSplit = make('span', `udock-split${micShownOff ? ' off' : ''}`)
  micSplit.dataset.feature = 'dock.mic'
  const bMic = make('button', 'b b-icon udock-smain') as HTMLButtonElement
  bMic.type = 'button'
  iconButton(bMic, micShownOff ? 'mic-off' : 'mic', micShownOff ? tr('Activer le micro', 'Unmute') : tr('Couper le micro', 'Mute'))
  bMic.addEventListener('click', () => toggleMicControl())
  bMic.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); dockMicMenu(micSplit) })
  const bMicChev = make('button', 'b udock-schev') as HTMLButtonElement
  bMicChev.type = 'button'
  iconButton(bMicChev, 'chevron-up', t.micOptions)
  bMicChev.addEventListener('click', (ev) => { ev.stopPropagation(); dockMicMenu(micSplit) })
  micSplit.append(bMic, bMicChev)

  const headSplit = make('span', `udock-split${headShownOff ? ' off' : ''}`)
  headSplit.dataset.feature = 'dock.headphone'
  const bHead = make('button', 'b b-icon udock-smain') as HTMLButtonElement
  bHead.type = 'button'
  iconButton(bHead, headShownOff ? 'headphone-off' : 'headphones', headShownOff ? tr('Activer le son', 'Undeafen') : tr('Couper le son', 'Deafen'))
  bHead.addEventListener('click', () => toggleHeadControl())
  bHead.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); dockHeadMenu(headSplit) })
  const bHeadChev = make('button', 'b udock-schev') as HTMLButtonElement
  bHeadChev.type = 'button'
  iconButton(bHeadChev, 'chevron-up', t.headsetOptions)
  bHeadChev.addEventListener('click', (ev) => { ev.stopPropagation(); dockHeadMenu(headSplit) })
  headSplit.append(bHead, bHeadChev)

  const bGear = make('button', 'b b-icon udock-gear') as HTMLButtonElement
  bGear.type = 'button'
  iconButton(bGear, 'settings', t.settings)
  bGear.addEventListener('click', () => openSettingsAt('voice'))

  ctrls.append(micSplit, headSplit, bGear)
  bar.append(profBtn, ctrls)
  dock.append(bar)
  return dock
}

export function userDockSig(): string {
  const self = me()
  const myName = self?.name ?? kept.get('rooftop.name') ?? ''
  const inVoice = !!(voice.channel || voice.call)
  const micShownOff = inVoice ? (voice.listening || voice.pushMuted || voice.muted || voice.deafened) : !navigationState.micOn
  const headShownOff = inVoice ? voice.deafened : navigationState.headOff
  const liveVc = voice.channel
    ? (voiceNet.channels.find((c) => c.id === voice.channel) ?? net.channels.find((c) => c.id === voice.channel))
    : undefined
  const vcName = voice.call
    ? (home.friends.get(voice.call)?.name ?? '')
    : (liveVc?.name ?? '')
  return JSON.stringify([
    lang,
    myName,
    myPhoto() ?? '',
    myStatus(),
    myStatusLine(),
    home.mood,
    voice.channel ?? '',
    voice.call ?? '',
    activeVoiceTimerStart() ?? 0,
    vcName,
    voiceNet.info?.name ?? net.info?.name ?? '',
    voiceNet.status,
    voice.mediaState,
    linkStats?.ms ?? linkMs ?? '',
    linkStats?.lost ?? '',
    micShownOff,
    headShownOff,
    voice.camera,
    voice.sharing,
    boardMode === 'sound' && !boardFor,
    mayWizzCall(),
    Date.now() < (wizzRests.get(wizzKey()) ?? 0),
    recorder.state.recording,
    recorder.state.clipArmed,
    menu.open && menu.tag === 'status',
  ])
}

/** The bottom-left dock (column or home) is on screen, and with it the voice card when one is in voice. */
export function voiceDockShown(): boolean {
  return win.classList.contains('extended') && !win.classList.contains('col-folded') && !win.classList.contains('login') && !win.classList.contains('prefs') && win.dataset.view !== 'settings' && !document.fullscreenElement
}

export function paintHomeDock(): void {
  const host = document.querySelector<HTMLElement>('#homedock')
  if (!host) return
  const show = win.classList.contains('extended')
    && !win.classList.contains('login')
    && !win.classList.contains('prefs')
    && win.dataset.view !== 'settings'
    && !win.classList.contains('has-sidebar')
    && !document.fullscreenElement
  host.hidden = !show
  if (!show) {
    if (sidebarState.homeDockSig) { sidebarState.homeDockSig = ''; host.replaceChildren() }
    return
  }
  const sig = userDockSig()
  if (sig === sidebarState.homeDockSig) return
  sidebarState.homeDockSig = sig
  host.replaceChildren(buildUserDock())
}
