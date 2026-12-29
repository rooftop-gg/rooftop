/** What the bar at the top holds on a phone: the page's title and its actions. On a wide window, the rail and the search do it all. */
import { icon } from '../../icons'
import { tr } from '../../words'
import { make } from '../core'
import { button } from './dom'
import type { Place, ShellDeps } from './types'

export interface TopBar {
  show: (inside: boolean) => void
  paint: (place: Place, inFullscreen: boolean) => void
}

export function createTopBar(deps: ShellDeps, go: { home: (withLaunch: boolean) => void }): TopBar {
  const win = document.querySelector<HTMLElement>('#win')!
  const bar = document.querySelector<HTMLElement>('.bar')!

  const barBrand = make('div', 'bar-brand')
  barBrand.id = 'barbrand'
  barBrand.hidden = true
  barBrand.innerHTML = '<i class="bar-brand-mark"></i><span>Rooftop</span>'

  const mobTitle = make('span', 'mob-title')
  mobTitle.id = 'mobtitle'
  // Before the button that folds the column, which comes and goes without moving them.
  bar.querySelector('.bar-left')!.prepend(barBrand, mobTitle)

  const mobFeedback = button('mobfeedback', 'b b-quiet mob-act')
  const mobSearch = button('mobsearch', 'b b-quiet b-icon mob-act')
  const mobAddFriend = button('mobaddfriend', 'b b-soft b-sm mob-act')
  const newRoom = button('topnewroom', 'b b-main')
  const onPhone = [mobTitle, mobFeedback, mobSearch, mobAddFriend, newRoom]
  for (const one of onPhone) one.hidden = true
  ;(bar.querySelector('.bar-right') ?? bar).append(mobFeedback, mobSearch, mobAddFriend, newRoom)

  newRoom.innerHTML = `${icon('plus')}<span>${tr('Salon', 'Room')}</span>`
  newRoom.title = tr('Lancer un salon', 'Start a room')
  mobFeedback.innerHTML = `${icon('megaphone')}<span>${tr('Feedback', 'Feedback')}</span>`
  mobFeedback.title = tr('Donner un avis', 'Send feedback')
  mobFeedback.setAttribute('aria-label', mobFeedback.title)
  mobSearch.innerHTML = icon('search')
  mobSearch.title = tr('Rechercher', 'Search')
  mobSearch.setAttribute('aria-label', mobSearch.title)
  mobAddFriend.innerHTML = `${icon('user-plus')}<span>${tr('Ajouter', 'Add')}</span>`
  mobAddFriend.title = tr('Ajouter un ami', 'Add a friend')

  mobFeedback.addEventListener('click', () => deps.openFeedback())
  mobSearch.addEventListener('click', () => deps.openSearch())
  mobAddFriend.addEventListener('click', () => deps.toggleAddFriend())
  newRoom.addEventListener('click', () => go.home(true))

  const titleOf = (place: Place): string => {
    if (place === 'servers') return tr('Serveurs', 'Servers')
    if (place === 'messages') return tr('Messages', 'Messages')
    if (place === 'profile') return tr('Profil', 'Profile')
    return tr('Accueil', 'Home')
  }
  let isInside = false
  return {
    show(inside) {
      isInside = inside
      barBrand.hidden = !inside || !win.classList.contains('extended')
      if (!inside) for (const one of onPhone) one.hidden = true
    },
    paint(place, inFullscreen) {
      barBrand.hidden = !isInside || !win.classList.contains('extended')
      // The phone's title and actions are hidden by the styles on a wide window, so its bar never moves.
      mobTitle.hidden = inFullscreen
      if (!inFullscreen) mobTitle.textContent = titleOf(place)
      mobFeedback.hidden = inFullscreen
      mobSearch.hidden = inFullscreen || place === 'profile'
      mobAddFriend.hidden = inFullscreen || place !== 'messages'
      newRoom.hidden = win.classList.contains('extended') || place !== 'home' || !deps.canCreateRoom()
    },
  }
}
