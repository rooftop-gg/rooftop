/** The radio on the stage: what plays, its sound, and the drawer to change station. */

import type { Channel, RadioState } from '../../../shared/protocol'
import { glyphButton, iconTextButton } from '../buttons'
import { el, sourceTabs } from './helpers'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  buildCustomRadiosSection: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildRadioForm: (room: Channel, onDone?: () => void) => HTMLFormElement
  buildRadioPresetsGrid: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildUrlForm: (channelId: string, hasActive: boolean, onSubmitted?: () => void) => HTMLElement
  deps: WatchStageDeps
  drawer: HTMLDivElement
  radioStage: HTMLDivElement
  s: WatchStageState
  tr: (fr: string, en: string) => string
}

export function radioStagePart({
  buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid, buildUrlForm, deps, drawer,
  radioStage, s, tr,
}: Uses) {
  function renderRadioStage(room: Channel, radio: RadioState, canLead: boolean, canControl: boolean): void {
    const snap = deps.radioSnapshot()
    const tunedHere = snap.roomId === room.id && snap.radio?.url === radio.url
    const volPct = Math.round(snap.volume * 100)
    const sig = JSON.stringify([
      room.id, radio.url, radio.title, radio.genre ?? '', radio.by, radio.hostOnly ?? false,
      tunedHere, snap.status, snap.muted, snap.deafened, volPct, canLead, canControl, s.drawerOpen, deps.lang(),
    ])
    if (s.lastRadioSig === sig) return
    s.lastRadioSig = sig

    const top = el('div', 'wt-head')
    const left = el('div', 'wt-head-left')
    const badge = el('span', `wt-badge radio${tunedHere && snap.status === 'playing' && !snap.deafened ? ' live-radio' : ''}`)
    badge.innerHTML = `${deps.icon('music')}<span>${tr('RADIO · EN FOND', 'RADIO · BG')}</span>`
    const meta = el('div', 'wt-meta')
    const title = el('b', 'wt-title', radio.title)
    const statusLabel = !tunedHere
      ? tr("Clique sur « Écouter en fond » pour l'entendre", 'Click "Listen in background" to tune in')
      : snap.deafened
        ? tr('Casque coupé', 'Deafened')
        : snap.status === 'connecting'
          ? tr('Connexion au flux…', 'Connecting to stream...')
          : snap.status === 'autoplay_blocked'
            ? tr('Clique sur « Activer le son »', 'Click "Enable audio"')
            : snap.status === 'error'
              ? tr('Flux interrompu · réessayer', 'Stream interrupted · retry')
              : snap.muted || snap.status === 'paused'
                ? tr('En pause (pour toi)', 'Paused (for you)')
                : tr('En écoute · continue sur Accueil & Messages', 'Playing · keeps going on Home & Messages')
    const subParts = [radio.genre, radio.by ? `${tr('par', 'by')} ${radio.by}` : '', statusLabel].filter(Boolean)
    const sub = el('small', 'wt-sub', subParts.join(' · '))
    meta.append(title, sub)
    left.append(badge, meta)

    const acts = el('div', 'wt-acts')
    if (!tunedHere) {
      const listenBtn = iconTextButton('b b-main b-sm', 'headphones', tr('Écouter en fond', 'Listen in background'), () => deps.onRadioListen(room))
      acts.append(listenBtn)
    } else {
      if (snap.status === 'autoplay_blocked' || snap.status === 'error') {
        const retryBtn = iconTextButton('b b-main b-sm', 'play', snap.status === 'autoplay_blocked' ? tr('Activer le son', 'Enable audio') : tr('Réessayer', 'Retry'), () => deps.onRadioRetry())
        acts.append(retryBtn)
      } else {
        const muteBtn = glyphButton('b b-soft b-icon b-sm', snap.muted ? 'play' : 'pause', snap.muted ? tr('Reprendre la radio', 'Resume radio') : tr('Mettre en pause (pour moi)', 'Pause radio (for me)'), () => deps.onRadioToggleMute())

        const volWrap = el('label', 'wt-vol-wrap')
        volWrap.title = `${tr('Volume radio', 'Radio volume')} (${volPct}%)`
        const volIco = el('span', 'wt-vol-ico')
        volIco.innerHTML = deps.icon(snap.muted || volPct === 0 ? 'volume-x' : 'volume-2')
        const volRange = el('input', 'wt-vol-range')
        volRange.type = 'range'
        volRange.min = '0'
        volRange.max = '100'
        volRange.value = String(volPct)
        volRange.setAttribute('aria-label', tr('Volume radio', 'Radio volume'))
        volRange.addEventListener('input', () => deps.onRadioSetVolume(Number(volRange.value) / 100))
        const volPctEl = el('span', 'wt-vol-pct', `${volPct}%`)
        volWrap.append(volIco, volRange, volPctEl)

        acts.append(muteBtn, volWrap)
      }

      const leaveLocalBtn = iconTextButton('b b-soft b-sm wt-local-off', 'volume-x', tr('Couper', 'Mute'), () => {
        if (!canLead) s.drawerOpen = false
        deps.onRadioDisconnectLocal()
      })
      leaveLocalBtn.title = tr('Couper la musique pour moi', 'Turn off music for me')
      acts.append(leaveLocalBtn)
    }

    if (canControl && (tunedHere || canLead)) {
      const stationsBtn = iconTextButton(`b b-soft b-sm${s.drawerOpen ? ' on' : ''}`, 'sliders', tr('Stations', 'Stations'), () => {
        s.drawerOpen = !s.drawerOpen
        s.lastRadioSig = ''
        s.lastDrawerSig = ''
        renderRadioStage(room, radio, canLead, canControl)
        renderRadioDrawer(room, radio, canLead, canControl)
      })
      acts.append(stationsBtn)
    }

    if (canLead) {
      const lockBtn = iconTextButton(`b b-quiet b-sm wt-lock${radio.hostOnly ? ' locked' : ''}`, radio.hostOnly ? 'lock' : 'unlock', radio.hostOnly ? tr('Hôte seul', 'Host only') : tr('Tous', 'Everyone'), () => deps.sendRadio(room.id, { op: 'policy', hostOnly: !radio.hostOnly }))
      lockBtn.title = radio.hostOnly
        ? tr('Seuls hôte et mods peuvent changer de station', 'Only host & mods can switch stations')
        : tr('Tout le salon peut changer de station', 'Everyone in the room can switch stations')
      acts.append(lockBtn)
    } else if (radio.hostOnly && !canControl) {
      const pill = el('span', 'wt-hostonly-pill')
      pill.innerHTML = `${deps.icon('lock')}<span>${tr('Hôte seul', 'Host only')}</span>`
      pill.title = tr("Seul l'hôte du salon peut changer ou couper la radio (tu peux régler ton volume ou la couper pour toi).", 'Only the room host can switch or stop the radio (you can adjust your volume or mute it for yourself).')
      acts.append(pill)
    }

    if (canControl && tunedHere) {
      const stopBtn = iconTextButton('b b-quiet b-sm wt-stop-btn', 'square', tr('Arrêter', 'Stop'), () => {
        s.drawerOpen = false
        deps.onRadioStopRoom(room.id)
        deps.sendRadio(room.id, { op: 'stop' })
      })
      stopBtn.title = tr('Arrêter la radio pour tout le salon', 'Stop radio for everyone in the room')
      acts.append(stopBtn)
    }

    top.append(left, acts)
    radioStage.replaceChildren(top)
  }

  function renderRadioDrawer(room: Channel, radio: RadioState, canLead: boolean, canControl: boolean): void {
    drawer.hidden = !s.drawerOpen
    if (!s.drawerOpen) return
    const snap = deps.radioSnapshot()
    const tunedHere = snap.roomId === room.id && snap.radio?.url === radio.url
    const canActOnRoom = canControl && (tunedHere || canLead)
    const activeTab: 'radio' | 'youtube' = s.launcherTab ?? 'radio'
    const sig = JSON.stringify(['radio-drawer', room.id, activeTab, radio.url, tunedHere, canLead, canControl, deps.lang()])
    if (s.lastDrawerSig === sig) return
    s.lastDrawerSig = sig

    const frag = document.createDocumentFragment()
    const quickBar = el('div', 'wt-drawer-bar')
    quickBar.dataset.feature = 'room.radio'
    if (tunedHere) {
      const muteMe = iconTextButton('b b-soft b-sm wt-local-off', 'volume-x', tr('Couper la musique (pour moi)', 'Turn off music (for me)'), () => {
        s.drawerOpen = false
        s.lastRadioSig = ''
        s.lastDrawerSig = ''
        drawer.hidden = true
        deps.onRadioDisconnectLocal()
      })
      quickBar.append(muteMe)
    } else {
      const listenMe = iconTextButton('b b-main b-sm', 'headphones', tr('Écouter la radio', 'Listen to radio'), () => {
        s.drawerOpen = false
        s.lastRadioSig = ''
        s.lastDrawerSig = ''
        drawer.hidden = true
        deps.onRadioListen(room)
      })
      quickBar.append(listenMe)
    }
    if (canActOnRoom) {
      const stopRoom = iconTextButton('b b-quiet b-sm wt-stop-btn', 'square', tr('Arrêter pour tout le salon', 'Stop for everyone'), () => {
        s.drawerOpen = false
        s.lastRadioSig = ''
        s.lastDrawerSig = ''
        drawer.hidden = true
        deps.onRadioStopRoom(room.id)
        deps.sendRadio(room.id, { op: 'stop' })
      })
      quickBar.append(stopRoom)
    }
    frag.append(quickBar)
    if (canActOnRoom) {
      const closeDrawer = () => {
        s.drawerOpen = false
        s.lastRadioSig = ''
        s.lastDrawerSig = ''
        drawer.hidden = true
      }
      const tabs = sourceTabs(tr, activeTab, (tab) => {
        s.launcherTab = tab
        s.lastDrawerSig = ''
        renderRadioDrawer(room, radio, canLead, canControl)
      })
      frag.append(tabs)
      if (activeTab === 'radio') {
        frag.append(el('small', 'wt-sec-lbl', tr('Changer de station (24/7 sans pub)', 'Switch station (24/7 ad-free)')))
        frag.append(buildRadioPresetsGrid(room, radio.url, closeDrawer))
        frag.append(buildCustomRadiosSection(room, radio.url, closeDrawer))
        frag.append(el('small', 'wt-sec-lbl', tr('Ou flux personnalisé (Icecast / MP3 / AAC / Ogg)', 'Or custom stream (Icecast / MP3 / AAC / Ogg)')))
        frag.append(buildRadioForm(room, closeDrawer))
      } else {
        frag.append(el('small', 'wt-sec-lbl', tr('Watch Together · YouTube & Twitch (coupe la radio)', 'Watch Together · YouTube & Twitch (replaces radio)')))
        frag.append(buildUrlForm(room.id, false, closeDrawer))
      }
    }
    drawer.replaceChildren(frag)
  }
  return { renderRadioStage, renderRadioDrawer }
}
