/** The launcher: start watching something or a radio, when nothing plays yet. */

import type { Channel } from '../../../shared/protocol'
import { glyphButton, iconTextButton, textButton } from '../buttons'
import { el, sourceTabs } from './helpers'
import type { WatchStageDeps, WatchStageState } from './types'

/** What it uses of createWatchController. */
interface Uses {
  buildCustomRadiosSection: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildRadioForm: (room: Channel, onDone?: () => void) => HTMLFormElement
  buildRadioPresetsGrid: (room: Channel, activeUrl: string | null, onDone?: () => void) => HTMLElement
  buildUrlForm: (channelId: string, hasActive: boolean, onSubmitted?: () => void) => HTMLElement
  deps: WatchStageDeps
  launcher: HTMLDivElement
  s: WatchStageState
  tr: (fr: string, en: string) => string
}

export function launcherPart({
  buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid, buildUrlForm, deps, launcher, s,
  tr,
}: Uses) {
  function renderLauncher(room: Channel, canLead: boolean, canControl: boolean, closePicker: () => void): void {
    const activeTab: 'radio' | 'youtube' = s.launcherTab ?? (room.muteOnJoin ? 'radio' : 'radio')
    const snap = deps.radioSnapshot()
    const bgActive = Boolean(snap.roomId && snap.radio)
    const ownerName = deps.roomOwnerName?.(room) ?? ''
    const sig = JSON.stringify([room.id, activeTab, !!room.muteOnJoin, !!room.micLocked, canLead, canControl, ownerName, bgActive, snap.roomId ?? '', snap.radio?.title ?? '', deps.lang()])
    if (s.lastLauncherSig === sig) return
    s.lastLauncherSig = sig

    const top = el('div', 'wt-launch-top')
    const titleWrap = el('div', 'wt-launch-title')
    const ico = el('span', `wt-launch-ico${activeTab === 'radio' ? ' radio' : ''}`)
    ico.innerHTML = deps.icon(activeTab === 'radio' ? 'music' : 'film')
    const copy = el('div', 'wt-launch-copy')
    copy.append(
      el('b', '', activeTab === 'radio'
        ? tr('Radio · Musique en fond', 'Radio · Background music')
        : tr('Watch Together · YouTube & Twitch', 'Watch Together · YouTube & Twitch')),
      el('small', '', !canControl
        ? tr("Seuls le créateur du salon et ses modérateurs peuvent lancer un flux sur le Hub.", 'Only the room owner and moderators can start media on the public Hub.')
        : activeTab === 'radio'
          ? tr('Radios 24/7 sans pub et flux Icecast/MP3 qui continuent en fond sur Accueil, Messages et en jeu.', '24/7 ad-free stations & Icecast/MP3 streams that keep playing in the background across Home, Messages, and games.')
          : tr('Regarde un live Twitch ou une vidéo YouTube ensemble avec le lecteur officiel, synchronisé pour tout le salon.', 'Watch a Twitch live stream or YouTube video together with the official player, synced for the whole room.')),
    )
    titleWrap.append(ico, copy)
    const closeBtn = glyphButton('b b-quiet b-icon b-sm', 'x', tr('Fermer', 'Close'), closePicker)
    top.append(titleWrap, closeBtn)

    const tabs = sourceTabs(tr, activeTab, (tab) => {
      s.launcherTab = tab
      s.lastLauncherSig = ''
      renderLauncher(room, canLead, canControl, closePicker)
    })

    const body = el('div', 'wt-launch-body')
    if (!canControl) {
      const owner = deps.roomOwnerName?.(room) ?? null
      const callout = el('div', 'wt-hostonly-card')
      const cLeft = el('div', 'wt-hostonly-left')
      const cIco = el('span', 'wt-hostonly-ico')
      cIco.innerHTML = deps.icon('lock')
      const cCopy = el('div', 'wt-hostonly-copy')
      cCopy.append(
        el('b', '', owner
          ? tr(`Réservé à ${owner} (hôte de ce salon)`, `Reserved to ${owner} (room host)`)
          : tr('Salon public · réservé aux modérateurs', 'Public room · moderators only')),
        el('small', '', owner
          ? tr(`Sur le Hub, seul l'hôte peut lancer la Radio, YouTube ou Twitch par défaut. Demande à ${owner} de cliquer sur le cadenas « Hôte seul » pour ouvrir à tous, ou crée ton propre salon en 1 clic.`, `On the Hub, only the room host can start Radio, YouTube, or Twitch by default. Ask ${owner} to click the "Host only" lock to allow everyone, or create your own room in 1 click.`)
          : tr('Dans ce salon public, seuls les modérateurs peuvent lancer la Radio, YouTube ou Twitch. Crée ton propre salon en 1 clic pour en profiter librement avec tes amis.', 'In this public room, only moderators can start Radio, YouTube, or Twitch. Create your own room in 1 click to enjoy them freely with friends.')),
      )
      cLeft.append(cIco, cCopy)
      callout.append(cLeft)
      if (deps.onCreateRoom) {
        const mkBtn = iconTextButton('b b-main b-sm', 'plus', tr('Créer mon salon', 'Create my room'), () => {
          closePicker()
          deps.onCreateRoom?.()
        })
        callout.append(mkBtn)
      }
      body.append(callout)
    } else {
      if (activeTab === 'radio') {
        body.append(el('small', 'wt-sec-lbl', tr('Stations 24/7 sans pub (1 clic · continue en fond)', '24/7 ad-free stations (1 click · plays in background)')))
        body.append(buildRadioPresetsGrid(room, null, closePicker))
        body.append(buildCustomRadiosSection(room, null, closePicker))
        body.append(buildRadioForm(room, closePicker))
      } else {
        body.append(buildUrlForm(room.id, false, closePicker))
      }
      if (canLead && deps.isOpenHub()) {
        const hint = el('div', 'wt-hostonly-tip')
        hint.innerHTML = `${deps.icon('lock')}<span></span>`
        hint.lastElementChild!.textContent = tr(
          'Par défaut sur le Hub, seul toi contrôles le flux. Une fois lancé, clique sur le cadenas pour ouvrir à tout le salon.',
          'On the Hub, only you control playback by default. Once started, click the lock icon to allow everyone in the room.',
        )
        body.append(hint)
      }
    }

    if (canLead) {
      const muteRow = el('div', 'wt-mute-row')
      const muteCopy = el('div', 'wt-mute-copy')
      muteCopy.append(
        el('b', '', tr('Entrée muette (salon musique / écoute)', 'Mute on join (music / study room)')),
        el('small', '', tr('Tout le monde rejoint micro coupé par défaut pour écouter au calme.', 'Everyone joins muted by default for calm listening.')),
      )
      const muteBtn = textButton(`b b-sm ${room.muteOnJoin ? 'b-main' : 'b-soft'}`, room.muteOnJoin ? tr('Activée', 'Enabled') : tr('Activer', 'Enable'), () => deps.toggleMuteOnJoin(room.id, !room.muteOnJoin))
      muteRow.append(muteCopy, muteBtn)
      body.append(muteRow)

      if (deps.toggleMicLocked) {
        const lockRow = el('div', 'wt-mute-row')
        const lockCopy = el('div', 'wt-mute-copy')
        lockCopy.append(
          el('b', '', tr('Micro bloqué (salon Chill)', 'Lock microphones (Chill room)')),
          el('small', '', tr('Personne ne peut activer son micro dans ce salon (musique / Watch Together uniquement).', 'Nobody can unmute their microphone in this room (music / Watch Together only).')),
        )
        const lockBtn = textButton(`b b-sm ${room.micLocked ? 'b-main' : 'b-soft'}`, room.micLocked ? tr('Bloqué', 'Locked') : tr('Bloquer', 'Lock'), () => deps.toggleMicLocked?.(room.id, !room.micLocked))
        lockRow.append(lockCopy, lockBtn)
        body.append(lockRow)
      }
    }

    const children: HTMLElement[] = [top]
    if (bgActive && snap.radio) {
      const bgBar = el('div', 'wt-active-bg-bar')
      const bgInfo = el('div', 'wt-active-bg-info')
      const bgIco = el('span', 'wt-rc-ico')
      bgIco.innerHTML = deps.icon('music')
      const bgTxt = el('span', '', `${tr('Musique en cours', 'Playing now')} · ${snap.radio.title}${snap.roomName ? ` (${snap.roomName})` : ''}`)
      bgInfo.append(bgIco, bgTxt)
      const cutBtn = iconTextButton('b b-quiet b-sm wt-stop-btn', 'volume-x', tr('Couper la musique', 'Turn off music'), () => {
        deps.onRadioDisconnectLocal()
        s.lastLauncherSig = ''
        closePicker()
      })
      bgBar.append(bgInfo, cutBtn)
      children.push(bgBar)
    }
    if (canControl) children.push(tabs)
    children.push(body)
    launcher.replaceChildren(...children)
  }
  return { renderLauncher }
}
