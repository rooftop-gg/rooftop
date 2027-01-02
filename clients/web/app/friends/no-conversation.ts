/** Messages on a wide window while no conversation is open: what to do next. */
import { icon } from '../../icons'
import { iconTextButton } from '../../buttons'
import { $, make } from '../core'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { askRow, askedRow, blockedRow, friendRow } from './friends'
import { nicknamesSig, shownName } from './nicknames'
import { home, launchQuickVoiceRoom, openAddSpaceModal, reportTelemetry, showAddFriend, tr } from '../index'

type Filter = 'online' | 'all' | 'pending' | 'blocked'
let filter: Filter = 'online'
let drawn = ''
export function paintNoConversation(shown: boolean): void {
  const box = $('#dmnone')
  box.hidden = !shown
  // Said by a class, not by `#talk:has(> .dmnone…)`: every line written would have all the others worked out again.
  box.parentElement!.classList.toggle('no-talk', shown)
  if (!shown || !win.classList.contains('extended')) {
    if (drawn) box.replaceChildren()
    drawn = ''
    return
  }
  const key = JSON.stringify([home.connected, home.version, lang, filter, nicknamesSig()])
  if (drawn === key) return
  drawn = key
  if (!home.connected) {
    filter = 'online'
    box.replaceChildren(make('span', 'dn-wait', tr('Chargement des messages…', 'Loading messages…')))
    return
  }
  const actions = make('div', 'dn-actions')
  const voiceBtn = iconTextButton('b b-main dn-voice', 'audio-lines', tr('Lancer un salon vocal', 'Start a voice room'), () => {
    voiceBtn.disabled = true
    void launchQuickVoiceRoom().finally(() => { voiceBtn.disabled = false })
  })
  const add = iconTextButton('b b-soft dn-add', 'user-plus', tr('Ajouter un ami', 'Add a friend'), () => showAddFriend(true))
  actions.append(voiceBtn, add)
  const friends = [...home.friends.values()].filter(p => !p.official)
    .sort((a, b) => Number(b.online) - Number(a.online) || shownName(a).localeCompare(shownName(b), lang))
  const online = friends.filter(p => p.online)
  const pending = home.asks.size + home.asked.size
  if (friends.length || pending || home.blocked.size) {
    const tabs = make('div', 'dn-tabs')
    tabs.setAttribute('role', 'group')
    tabs.setAttribute('aria-label', t.friends)
    const tab = (id: Filter, label: string, count: number): void => {
      const button = make('button', 'b b-tab b-sm', label + ' (' + count + ')')
      button.type = 'button'
      button.dataset.filter = id
      button.setAttribute('aria-pressed', String(filter === id))
      button.addEventListener('click', () => {
        if (filter === id) return
        filter = id
        paintNoConversation(true)
        box.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
      })
      tabs.append(button)
    }
    tab('online', tr('En ligne', 'Online'), online.length)
    tab('all', tr('Tous', 'All'), friends.length)
    tab('pending', tr('En attente', 'Friend requests'), pending)
    tab('blocked', tr('Bloqués', 'Blocked'), home.blocked.size)
    const list = make('div', 'known dn-list')
    if (filter === 'pending') {
      for (const p of home.asks.values()) list.append(askRow(p))
      for (const p of home.asked.values()) list.append(askedRow(p))
    } else if (filter === 'blocked') {
      for (const p of home.blocked.values()) list.append(blockedRow(p))
    } else {
      for (const p of filter === 'online' ? online : friends) list.append(friendRow(p))
    }
    if (!list.childElementCount) {
      const empty = {
        online: tr('Aucun ami en ligne.', 'Nobody yet.'),
        all: tr('Aucun ami pour le moment', 'No friends yet'),
        pending: tr('Aucune demande en attente.', 'All caught up.'),
        blocked: tr('Aucune personne bloquée.', 'Nobody.'),
      }
      list.append(make('p', '', empty[filter]))
    }
    const previous = box.querySelector<HTMLElement>('.dn-list')
    const scroll = previous?.dataset.filter === filter ? previous.scrollTop : 0
    list.dataset.filter = filter
    box.replaceChildren(tabs, list, actions)
    list.scrollTop = scroll
    return
  }
  const serverBtn = iconTextButton('b b-soft dn-server', 'globe', tr('Rejoindre ou créer un serveur', 'Join or create a server'), () => {
    reportTelemetry('ux_feed_action', 'zero_friend_server')
    openAddSpaceModal()
  })
  actions.append(serverBtn)
  const ico = make('span', 'dn-ico')
  ico.innerHTML = icon('message-square')
  box.replaceChildren(ico, make('h2', '', tr("Aucun ami pour l'instant", 'No friends yet')),
    make('p', '', tr('Lance un salon vocal et envoie le lien, ou ajoute un ami par son pseudo.', 'Start a voice room and send the link, or add a friend by handle.')), actions)
}
