/** A phone's tabs at the bottom: Accueil, Serveurs, Messages, Profil. */
import { navigationSwipe } from './navigation-swipe'
import { icon } from '../../icons'
import { tr } from '../../words'
import { make } from '../core'
import { badgeText, button } from './dom'
import type { Place, ShellDeps } from './types'

export interface BottomTabs {
  hide: () => void
  paint: (place: Place) => void
  paintMe: () => void
}

export function createBottomTabs(deps: ShellDeps, go: { home: () => void; closeHome: () => void }): BottomTabs {
  const win = document.querySelector<HTMLElement>('#win')!
  const nav = document.createElement('nav')
  nav.id = 'mobiletabs'
  nav.setAttribute('role', 'tablist')
  nav.hidden = true
  const tab = (id: string, press: () => void): HTMLButtonElement => {
    const one = button(id, 'b mobtab-btn')
    one.setAttribute('role', 'tab')
    one.addEventListener('click', press)
    return one
  }
  const home = tab('mobtab-home', () => go.home())
  const servers = tab('mobtab-servers', () => { go.closeHome(); deps.openServers() })
  const msgs = tab('mobtab-msgs', () => { go.closeHome(); deps.openMessages() })
  const prof = tab('mobtab-prof', () => { go.closeHome(); deps.openProfile() })
  const serversBadge = make('i', 'mobtab-badge')
  const msgsBadge = make('i', 'mobtab-badge')
  const say = (one: HTMLElement, ico: string, label: string, badge?: HTMLElement): void => {
    one.innerHTML = `<span class="mobtab-ico">${ico}</span><span>${label}</span>`
    if (badge) one.firstElementChild!.append(badge)
  }
  say(home, icon('house'), tr('Accueil', 'Home'))
  say(servers, icon('globe'), tr('Serveurs', 'Servers'), serversBadge)
  say(msgs, icon('message-square'), tr('Messages', 'Messages'), msgsBadge)
  say(prof, '', tr('Profil', 'Profile'))
  nav.setAttribute('aria-label', tr('Navigation mobile', 'Mobile navigation'))
  const tabs = [home, servers, msgs, prof]
  nav.append(...tabs)
  navigationSwipe(nav, () => {
    const from = tabs.findIndex(tab => tab.classList.contains('on'))
    if (from < 0 || nav.hidden) return
    return dx => {
      if (!nav.hidden && tabs[from]?.classList.contains('on')) tabs[from - Math.sign(dx)]?.click()
    }
  })
  win.append(nav)

  const light = (one: HTMLElement, on: boolean): void => {
    one.classList.toggle('on', on)
    one.setAttribute('aria-selected', String(on))
  }
  const count = (badge: HTMLElement, n: number): void => {
    badge.hidden = !n
    badge.textContent = badgeText(n)
  }
  return {
    hide() {
      nav.hidden = true
      win.classList.remove('has-mobtabs')
    },
    paint(place) {
      nav.hidden = false
      win.classList.add('has-mobtabs')
      count(msgsBadge, deps.waiting())
      count(serversBadge, deps.serversUnread())
      light(home, place === 'home')
      light(servers, place === 'servers' || place === 'room')
      light(msgs, place === 'messages')
      light(prof, place === 'profile')
    },
    /** One's own face, in the Profil tab. */
    paintMe() {
      const ava = make('span', 'mobtab-ava')
      ava.append(deps.myFace(), make('i', `mobtab-dot tone-${deps.myStatusTone()}`))
      prof.querySelector('.mobtab-ico')!.replaceChildren(ava)
    },
  }
}
