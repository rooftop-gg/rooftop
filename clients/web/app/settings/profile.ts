import { shell } from '../shell'
/** Settings: the profile cards. */
import { play as sound } from '../../runtime/sounds'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { bannerColor } from '../../../../shared/banners'
import {
  type ChatStyle, type ProfileInput, DEFAULT_PROFILE_ID, type Profile, CHAT_STYLE_VIEWS,
} from '../../../../shared/profiles'
import { win } from '../../scene'
import { t } from '../../words'
import { kept, make } from '../core'
import '../shell'
import {
  accountState, activeProfileForContext, AUTO_AWAY, autoAwayOn, card, defaultAvatar,
  friendsProfileState, home, kw, lootPanel, paint, paintStyle, presenceState,
  PROFILE_BANNER, profileAvatarUrl, readerStyleView, renderDualStudioPreview, renderStyleHeaderActions,
  renderStyleStudioV2, segmented, setPrefs, setReaderStyleView, setRow, switchRow, tr,
} from '../index'
import { profileCard } from './profile-card'

export function profileCards(again: () => void): HTMLElement[] {
  const realName = kept.get('rooftop.name') || accountState.account.name || ''
  const edited = activeProfileForContext(false)
  const name = edited.name || realName
  const photo = profileAvatarUrl(edited) || defaultAvatar(name)
  const banner = bannerColor(edited.color)
  const editedStyle: ChatStyle = { ...(edited.style ?? {}) }

  const saveEdited = (patch: ProfileInput) => {
    if (patch.color) kept.set(PROFILE_BANNER, bannerColor(patch.color))
    home.saveProfile({ id: DEFAULT_PROFILE_ID, ...patch })
    sound('tick')
    paintStyle()
    again()
  }

  // How one writes: sticky preview + Writing Style v2 4-tab studio (Colors, Signs, Text, Styles).
  const styleCard = make('div', 'sbox prof-style-sec')
  const styleHead = make('div', 'prof-studio-head sbox-head-row')
  const styleTitleWrap = make('div', 'prof-studio-title')
  const styleIco = make('i', 'sbox-ico')
  styleIco.innerHTML = icon('sparkles')
  const liveDot = make('i', `prof-live-dot${editedStyle.paused ? ' is-paused' : ''}`)
  styleTitleWrap.append(styleIco, liveDot, make('h4', '', t.profileStyleTitle))
  const commitStyle = (next: ChatStyle | null) => {
    friendsProfileState.composerStyleOverride = undefined
    saveEdited({ style: next })
  }
  styleHead.append(
    styleTitleWrap,
    renderStyleHeaderActions({ style: editedStyle, onCommit: commitStyle, onRedraw: again }),
  )
  styleCard.append(styleHead)

  const previewSticky = make('div', 'prof-preview-sticky')
  const repaintPreview = (overrideHex?: string) => {
    const tmp: Profile = { ...edited, color: overrideHex ?? banner }
    previewSticky.replaceChildren(renderDualStudioPreview(tmp, tmp.style))
  }
  repaintPreview()
  styleCard.append(previewSticky)
  const hero = profileCard({ profile: edited, name, handle: realName, photo, banner, save: saveEdited, again, onColour: repaintPreview })

  styleCard.append(renderStyleStudioV2({
    profile: edited,
    style: editedStyle,
    onCommit: commitStyle,
    onRedraw: again,
  }))

  // Others' styles, and going away on its own
  const viewMode = readerStyleView()
  const viewSeg = segmented(CHAT_STYLE_VIEWS.map((v) => ({
    label: v === 'full' ? t.styleViewFull : v === 'subtle' ? t.styleViewSubtle : t.styleViewSober,
    on: viewMode === v,
    pick: () => { setReaderStyleView(v); sound('tick') },
  })))
  const presenceCard = card(
    { icon: 'eye', title: tr('Lecture & présence', 'Reading & presence') },
    setRow(t.styleViewTitle, t.styleViewAbout, viewSeg),
    switchRow(t.autoAwayLabel, t.autoAwayAbout, autoAwayOn(), (on) => {
      kept.set(AUTO_AWAY, on ? '' : '0')
      if (!on && presenceState.autoAwayActive) { presenceState.autoAwayActive = false; home.setStatus('online', true) }
      paint()
      again()
    }),
  )
  // Quick Loot & Inventory entry card (reachable on mobile & desktop directly from Profile!)
  const lootEntry = make('div', 'sbox prof-loot-card')
  const unopened = home.unopenedLootCount
  const ownedBadges = home.inventory.badges.length
  const lootLeft = make('div', 'prof-loot-left')
  const lootThumb = make('img', 'prof-loot-thumb') as HTMLImageElement
  lootThumb.src = 'assets/loot/lootbox-closed.webp'
  lootThumb.alt = ''
  lootThumb.width = 44
  lootThumb.height = 44
  const lootCopy = make('div', 'prof-loot-copy')
  const crateWords = unopened === 1 ? tr('1 coffre à ouvrir', '1 crate ready to open') : tr(`${unopened} coffres à ouvrir`, `${unopened} crates ready to open`)
  const badgeWords = ownedBadges === 1 ? tr('1 badge', '1 badge') : tr(`${ownedBadges} badges`, `${ownedBadges} badges`)
  lootCopy.append(
    make('b', '', tr('Inventaire & Loots', 'Loot & Inventory')),
    make('small', '', unopened > 0
      ? `${crateWords} · ${badgeWords}`
      : tr(`Tes coffres Rooftop et tes badges à collectionner (${ownedBadges} ${ownedBadges > 1 ? 'débloqués' : 'débloqué'})`, `Your Rooftop crates and collectible badges (${ownedBadges} unlocked)`)),
  )
  lootLeft.append(lootThumb, lootCopy)
  const lootGo = textButton(`b b-sm ${unopened > 0 ? 'b-main' : 'b-soft'}`, unopened > 0 ? (unopened === 1 ? tr('Ouvrir mon coffre', 'Open my crate') : tr('Ouvrir mes coffres', 'Open my crates')) : tr('Voir l’inventaire', 'Open inventory'), () => {
    setPrefs(false)
    shell.closeHome()
    lootPanel.open()
    paint()
  })
  lootEntry.append(lootLeft, lootGo)

  kw(hero, 'profil profile pseudo nom name identite identity avatar photo image portrait preset recadrer crop banniere banner couleur color statut status en ligne occupe absent invisible humeur mood message perso bio biographie')
  kw(lootEntry, 'loot lootbox coffre inventaire inventory badge badges collection collector early adopter')
  kw(styleCard, 'style chat police font pseudo badge effet rp')
  kw(presenceCard, 'presence style sobre auto away absent')

  if (win.classList.contains('compact')) {
    const details = make('details', 'prof-group')
    details.dataset.profileGroup = 'style'
    details.dataset.keywords = styleCard.dataset.keywords ?? ''
    details.append(make('summary', '', t.profileStyleTitle), styleCard)
    return [hero, lootEntry, presenceCard, details]
  }
  return [hero, lootEntry, styleCard, presenceCard]
}
