/** Settings: notifications. */
import {
  hasCustomSound, setCustomSound, soundsOn, soundVolume, soundPack, setSoundPack, loadSounds, previewSound, setSounds, setSoundVolume, soundActiveChatOn, setSoundActiveChat,
  soundCategoryOn, setSoundCategory, announceSupported, announceOn, setAnnounce, announce,
} from '../../runtime/sounds'
import type { DeviceKind, Where } from '../../../../shared/home'
import { soundboxVolume, setSoundboxVolume } from '../../runtime/soundbox'
import type { AgentScope } from '../../../../shared/account'
import { iconTextButton, textButton } from '../../buttons'
import { t, lang } from '../../words'
import { act, kept, make, rooftop } from '../core'
import '../shell'
import {
  accountState, askNotifyLater, card, home, isBusy, kw, localRoomPrefs, lookState, MARKS, marksOn, NOTIFY,
  NOTIFY_CALLS, NOTIFY_DM, NOTIFY_FRIEND_VOICE, NOTIFY_FRIENDS, NOTIFY_MENTIONS, NOTIFY_ROOM, NOTIFY_TEXT, NOTIFY_WHEN_FOCUSED,
  notifyCallsOn, notifyDmOn, notifyFriendVoiceOn, notifyFriendsOn, notifying, notifyMentionsOn, notifyMuteRemainingLabel, notifyRoomOn, notifyWhenFocusedOn,
  paint, roomCutUntil, roomNotifyOf, rooms, segmented, setMyStatus, setNotifyGloballyMuted, setRoomNotify, setRow,
  showNoticeToast, slider, switchRow, tr,
} from '../index'

export function notificationsCards(again: () => void): HTMLElement[] {
  const out: HTMLElement[] = []

  // Live Do Not Disturb (Busy) banner with 1-click resume
  if (isBusy()) {
    const banner = make('div', 'notif-busy-banner')
    const copy = make('div', 'notif-busy-copy')
    copy.append(
      make('strong', '', tr('Mode Ne pas déranger actif', 'Do Not Disturb is active')),
      make('span', '', tr(
        'Ton statut Occupé met en pause les notifications système et les sons de messages.',
        'Your Busy status pauses system notifications and message sounds.',
      )),
    )
    const resume = act(tr('Repasser en ligne', 'Switch to Online'), false, () => {
      setMyStatus('online')
      again()
    })
    resume.classList.add('b-sm')
    banner.append(copy, resume)
    out.push(banner)
  }

  // Temporary global notification mute card (keeps Online status while silencing all alerts)
  {
    const muteRem = notifyMuteRemainingLabel()
    const cardEl = make('div', `notif-gmute-card${muteRem ? ' active' : ''}`)
    const top = make('div', 'notif-gmute-top')
    const copy = make('div', 'notif-busy-copy')
    copy.append(
      make('strong', '', muteRem
        ? tr(`Notifications coupées (${muteRem})`, `Notifications muted (${muteRem})`)
        : tr('Mute temporaire global des notifications', 'Temporary global notification mute')),
      make('span', '', tr(
        'Coupe bannières, toasts et sons d’alerte pendant la durée choisie tout en restant En ligne.',
        'Silences banners, toasts, and alert sounds for the chosen duration while staying Online.',
      )),
    )
    top.append(copy)
    if (muteRem) {
      const clearBtn = act(tr('Réactiver', 'Unmute'), false, () => {
        setNotifyGloballyMuted(null)
        showNoticeToast(tr('Notifications réactivées', 'Notifications unmuted'))
        again()
      })
      clearBtn.classList.add('b-sm')
      top.append(clearBtn)
    }
    const pills = make('div', 'notif-gmute-pills')
    for (const [label, dur] of [
      ['15 min', 15 * 60_000],
      ['1 h', 3_600_000],
      ['2 h', 2 * 3_600_000],
      ['8 h', 8 * 3_600_000],
      [tr("Jusqu'à réactivation", 'Until unmuted'), Number.POSITIVE_INFINITY],
    ] as const) {
      const btn = textButton('b b-soft b-xs', label, () => {
        setNotifyGloballyMuted(dur)
        const rem = notifyMuteRemainingLabel()
        showNoticeToast(rem ? tr(`Notifications coupées (${rem})`, `Notifications muted (${rem})`) : tr('Notifications coupées', 'Notifications muted'))
        again()
      })
      pills.append(btn)
    }
    cardEl.append(top, pills)
    out.push(cardEl)
  }

  // Card 1: System & Desktop Notifications
  const notifRows: Array<HTMLElement | false | null> = []
  const state = rooftop.notifyState()
  if (state !== 'none') {
    notifRows.push(switchRow(
      tr('Activer les notifications système', 'Enable system notifications'),
      tr('Bannières natives du système pour tes messages, mentions et appels.', 'Native OS banners for your messages, mentions, and calls.'),
      notifying(),
      () => {
        const cur = rooftop.notifyState()
        if (cur === 'default') { askNotifyLater(); kept.set(NOTIFY, ''); void rooftop.notifyAsk().then(() => again()); return }
        if (cur === 'denied') { again(); return }
        kept.set(NOTIFY, kept.get(NOTIFY) === '0' ? '' : '0')
        again()
      },
    ))
    if (state === 'denied') {
      notifRows.push(make('p', 'bad', t.notifyBlocked))
    }
    if (notifying()) {
      notifRows.push(setRow(
        tr('Quand prévenir', 'When to alert'),
        tr('« Toujours » affiche aussi les bannières fenêtre active (double écran).', '"Always" also shows banners while Rooftop is focused (dual monitor).'),
        segmented([
          { label: tr('En arrière-plan', 'Background'), on: !notifyWhenFocusedOn(), pick: () => { kept.set(NOTIFY_WHEN_FOCUSED, ''); again() } },
          { label: tr('Toujours', 'Always'), on: notifyWhenFocusedOn(), pick: () => { kept.set(NOTIFY_WHEN_FOCUSED, '1'); again() } },
        ]),
      ))
      notifRows.push(switchRow(t.notifyText, t.notifyTextAbout, kept.get(NOTIFY_TEXT) !== '0', (on) => { kept.set(NOTIFY_TEXT, on ? '' : '0') }))
    }
  }
  notifRows.push(switchRow(t.marks, t.marksAbout, marksOn(), (on) => { kept.set(MARKS, on ? '' : '0'); paint() }))

  notifRows.push(make('div', 'notif-subhead', tr("Types d'alertes", 'Alert types')))
  notifRows.push(
    switchRow(tr('Messages privés (DM)', 'Direct messages'), tr('Nouveaux messages dans tes conversations privées.', 'New messages in your private conversations.'), notifyDmOn(), (on) => { kept.set(NOTIFY_DM, on ? '' : '0') }),
    switchRow(tr('Messages de salon', 'Room messages'), tr('Chaque message des salons réglés sur « Tous les messages ».', 'Every message in rooms set to "All messages".'), notifyRoomOn(), (on) => { kept.set(NOTIFY_ROOM, on ? '' : '0') }),
    switchRow(tr('@Mentions et réponses', '@Mentions and replies'), tr("Quand quelqu'un te cite ou répond à un de tes messages.", 'When someone tags or replies to one of your messages.'), notifyMentionsOn(), (on) => { kept.set(NOTIFY_MENTIONS, on ? '' : '0') }),
    switchRow(tr('Appels entrants et Wizz', 'Incoming calls and Nudges'), tr("Sonneries d'appel privé et secousses Wizz.", 'Private call rings and Wizz nudges.'), notifyCallsOn(), (on) => { kept.set(NOTIFY_CALLS, on ? '' : '0') }),
    switchRow(tr('Un ami rejoint un vocal', 'Friend joins voice'), tr('Une alerte par soirée max pour rejoindre un ami en vocal en un clic.', 'At most one alert per evening to join a friend in voice in one click.'), notifyFriendVoiceOn(), (on) => { kept.set(NOTIFY_FRIEND_VOICE, on ? '' : '0') }),
    switchRow(tr('Amis en ligne et demandes', 'Friends online and requests'), tr("Connexion d'un ami et demandes d'amis.", 'Friend sign-in and friend requests.'), notifyFriendsOn(), (on) => { kept.set(NOTIFY_FRIENDS, on ? '' : '0') }),
  )
  if (notifying()) {
    const testSys = act(tr('Tester une notification', 'Test notification'), false, () => {
      const cue = soundsOn() && soundVolume() > 0.01
      if (cue) previewSound('message')
      void rooftop.notify({
        key: 'test',
        title: 'Rooftop',
        body: tr('Les notifications système fonctionnent !', 'System notifications are working!'),
        silent: cue,
      })
      showNoticeToast(tr('Notification de test envoyée', 'Test notification sent'))
    })
    testSys.classList.add('b-sm')
    notifRows.push(setRow(
      tr('Vérifier les notifications système', 'Test system notifications'),
      tr('Envoie une alerte système et joue le son de message.', 'Sends a real system alert and plays the message sound.'),
      testSys,
    ))
  }

  if (home.connected) {
    const { ios, android } = home.pushPhones
    const totalPhones = ios + android
    const phoneSub = totalPhones > 0 ? t.pushPhoneCount(ios, android) : t.pushPhoneNone
    const testBtn = act(lookState.pushTestBusy ? t.pushTesting : t.pushTestBtn, false, () => {
      if (lookState.pushTestBusy) return
      lookState.pushTestBusy = true
      lookState.pushTestStatus = null
      home.testPush()
      again()
    })
    testBtn.disabled = lookState.pushTestBusy || totalPhones === 0
    notifRows.push(setRow(t.pushPhoneTitle, phoneSub, testBtn))
    if (lookState.pushTestStatus) notifRows.push(make('p', lookState.pushTestStatus.ok ? 'ok' : 'bad', lookState.pushTestStatus.text))
  }
  out.push(kw(card({ icon: 'bell', title: tr('Notifications système', 'System notifications') }, ...notifRows), 'notif notification alerte alertes mention wizz silencieux push mobile badge'))

  // Card 2: Sounds & Volume + Interactive Per-Event Sound Matrix
  const soundRows: Array<HTMLElement | false | null> = [
    switchRow(t.rooftopSounds, t.soundsAbout, soundsOn(), (on) => { setSounds(on); again() }),
  ]
  if (soundsOn()) {
    const activePack = soundPack()
    const pickPack = (pack: ReturnType<typeof soundPack>): void => {
      setSoundPack(pack)
      again()
      const sampleCue = pack === 'msn' ? 'wizz' : 'join'
      void loadSounds(pack).then(() => previewSound(sampleCue, pack)).catch(() => undefined)
    }
    soundRows.push(setRow(
      tr('Pack de sons', 'Sound pack'),
      tr('Neutre par défaut. Import local par catégorie (5 s, 512 Ko max).', 'Neutral by default. Local imports per category (5 s, 512 KB max).'),
      segmented([
        { label: tr('Neutre', 'Neutral'), on: activePack === 'neutral', pick: () => pickPack('neutral') },
        { label: 'Rooftop', on: activePack === 'rooftop', pick: () => pickPack('rooftop') },
        { label: tr('Classique', 'Classic'), on: activePack === 'classic', pick: () => pickPack('classic') },
        { label: 'MSN', on: activePack === 'msn', pick: () => pickPack('msn') },
      ]),
    ))

    const volSlider = slider('soundvol', 0, 100, Math.round(soundVolume() * 100), (value) => `${value} %`, (value) => {
      setSoundVolume(value / 100)
    })
    volSlider.querySelector('input')?.addEventListener('change', () => {
      if (soundVolume() > 0.01) previewSound('message')
    })
    soundRows.push(setRow(
      tr('Volume des notifications et effets', 'Notification and cue volume'),
      tr('Ajuste le niveau des messages, mentions et alertes.', 'Adjusts loudness for messages, mentions, and alerts.'),
      volSlider,
    ))

    const sbxSlider = slider('soundboxvol', 0, 100, Math.round(soundboxVolume() * 100), (value) => `${value} %`, (value) => {
      setSoundboxVolume(value / 100)
    })
    soundRows.push(setRow(
      tr('Volume de la Soundbox', 'Soundbox volume'),
      tr('Clips partagés par tes amis en vocal ou en DM.', 'Clips played by friends in voice rooms or DMs.'),
      sbxSlider,
    ))

    soundRows.push(switchRow(
      tr('Son dans la conversation ouverte', 'Sound in active conversation'),
      tr('Joue un son discret même quand le salon ou le DM est ouvert devant toi.', 'Plays a soft cue even while the room or DM is open in front of you.'),
      soundActiveChatOn(),
      (on) => { setSoundActiveChat(on) },
    ))

    soundRows.push(make('div', 'notif-subhead', tr('Sons par événement', 'Sounds by event')))
    const soundMatrix: Array<[Parameters<typeof previewSound>[0], Parameters<typeof soundCategoryOn>[0], string, string]> = [
      ['message', 'dm', tr('Messages privés (DM)', 'Direct messages'), tr('Message reçu dans une conversation privée.', 'Incoming message in a direct conversation.')],
      ['chat', 'room', tr('Messages de salon', 'Room messages'), tr('Nouveau message dans un salon en mode « Tous ».', 'New message in a room set to "All".')],
      ['mention', 'mention', tr('@Mentions et réponses', '@Mentions and replies'), tr("Quand quelqu'un te tague ou te répond.", 'When someone tags or replies to you.')],
      ['join', 'presence', tr('Présence vocale', 'Voice presence'), tr("Arrivée, départ et partage d'écran.", 'Join, leave, and screen share cues.')],
      ['wizz', 'wizz', tr('Wizz et secousses', 'Wizz and nudges'), tr("Son signature quand un ami t'envoie un wizz.", 'Signature chime when a friend nudges you.')],
      ['online', 'online', tr('Amis en ligne', 'Friends online'), tr('Signal MSN quand un ami ouvre Rooftop.', 'MSN-style cue when a friend comes online.')],
      ['mute', 'ui', tr('Interface et micro', 'UI and mic'), tr('Micro coupé, sourdine, push-to-talk et clics.', 'Mute, deafen, push-to-talk, and clicks.')],
    ]
    for (const [cue, cat, label, about] of soundMatrix) {
      const actions = make('div', 'snd-row-actions')
      const playBtn = iconTextButton('b b-soft b-sm snd-play-btn', 'volume-2', tr('Écouter', 'Preview'), () => previewSound(cue))

      const sw = make('button', 'switch b b-row')
      sw.type = 'button'
      sw.setAttribute('role', 'switch')
      sw.setAttribute('aria-label', label)
      sw.setAttribute('aria-checked', String(soundCategoryOn(cat)))
      sw.append(make('i', 'knob'))
      sw.addEventListener('click', () => {
        const next = sw.getAttribute('aria-checked') !== 'true'
        sw.setAttribute('aria-checked', String(next))
        setSoundCategory(cat, next)
      })
      const reset = hasCustomSound(cue)
      const action = reset ? tr('Réinitialiser', 'Reset') : tr('Importer', 'Import')
      const custom = make('button', 'b b-soft b-sm', action)
      custom.type = 'button'
      custom.setAttribute('aria-label', action + ' · ' + label)
      const apply = async (file: File | null): Promise<void> => {
        try {
          await setCustomSound(cue, file)
          again()
          previewSound(cue)
        } catch {
          showNoticeToast(tr('Enregistrement impossible. Vérifie le format, la taille (512 Ko), la durée (5 s) et le stockage disponible.', 'Cannot save. Check format, size (512 KB), duration (5 s) and available storage.'))
        }
      }
      custom.addEventListener('click', () => {
        if (reset) { void apply(null); return }
        const picker = make('input')
        picker.type = 'file'
        picker.accept = 'audio/*'
        picker.addEventListener('change', () => {
          const file = picker.files?.[0]
          if (file) void apply(file)
        }, { once: true })
        picker.click()
      })
      actions.append(playBtn, custom, sw)
      soundRows.push(setRow(label, about, actions))
    }

    if (announceSupported()) {
      soundRows.push(switchRow(t.voiceAnnounce, t.voiceAnnounceAbout, announceOn(), (on) => {
        setAnnounce(on)
        if (on) announce(t.voiceJoinedToast(kept.get('rooftop.name') || accountState.account.name || 'Rooftop'), lang)
        again()
      }))
    }
  }
  out.push(kw(card({ icon: 'volume-2', title: tr('Sons et volume', 'Sounds and volume') }, ...soundRows), 'son sons pack audio volume soundbox alerte wizz zumbido nudge msn mention silencieux rooftop'))

  // Card 3: Per-Room Overrides
  const allRoomIds = new Set<string>([...Object.keys(localRoomPrefs), ...home.roomPrefs.keys()])
  const overridden: Array<{ id: string; name: string; badge: string }> = []
  for (const rid of allRoomIds) {
    const mode = roomNotifyOf(rid)
    const cut = roomCutUntil(rid)
    if (mode === 'all' && !cut) continue
    const room = rooms().find((one) => one.id === rid)
    const name = room ? `# ${room.name}` : `# ${rid}`
    let badge = mode === 'muted' ? tr('Muet', 'Muted') : tr('@mentions uniquement', '@mentions only')
    if (cut) {
      const hhmm = new Date(cut).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      badge = `${tr("Muet jusqu'à", 'Muted until')} ${hhmm}`
    }
    overridden.push({ id: rid, name, badge })
  }
  if (overridden.length) {
    overridden.sort((a, b) => a.name.localeCompare(b.name))
    const overrideRows = overridden.map((one) => {
      const reset = act(tr('Rétablir (Tous)', 'Reset (All)'), false, () => {
        setRoomNotify(one.id, 'all')
        again()
      })
      reset.classList.add('b-sm')
      const row = setRow(one.name, one.badge, reset)
      return row
    })
    out.push(card({ icon: 'hash', title: tr('Salons personnalisés', 'Custom room overrides') }, ...overrideRows))
  } else {
    out.push(card(
      { icon: 'hash', title: tr('Salons personnalisés', 'Custom room overrides') },
      make('p', 'note', tr(
        'Tous tes salons suivent les réglages ci-dessus. Ouvre les réglages d’un salon pour le passer en @mentions ou Muet.',
        'All your rooms follow the settings above. Open any room settings to set @mentions only or Muted.',
      )),
    ))
  }

  return out
}

export interface MergedDevice {
  id: string
  label: string
  kind: DeviceKind
  os: string
  browser?: string
  version?: string
  location?: string
  scopes?: AgentScope[]
  lastSeenAt: number
  current: boolean
  online: boolean
  persisted: boolean
  where?: Where
}
