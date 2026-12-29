import { shell } from '../shell'
/** Settings: the profile cards. */
import { play as sound } from '../../runtime/sounds'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { bannerColor, BANNER_COLORS } from '../../../../shared/banners'
import {
  type ChatStyle, type ProfileInput, DEFAULT_PROFILE_ID, hasExpressiveStyle, type Profile, cleanChatStyle, CHAT_COLOR_MODES,
  defaultSecondaryColor, CHAT_FONTS, CHAT_FRAMES, CHAT_STYLE_VIEWS,
} from '../../../../shared/profiles'
import { win } from '../../scene'
import { t, lang } from '../../words'
import { kept, make } from '../core'
import '../shell'
import {
  stylePresetChips, accountState, activeProfileForContext, AUTO_AWAY, autoAwayOn, card, defaultAvatar, fontLabel, frameLabel,
  friendsProfileState, home, kw, lootPanel, modeLabel, paint, paintBanner, paintStyleButton, presenceState,
  PROFILE_BANNER, profileAvatarUrl, readerStyleView, renderDualStudioPreview, segmented, setPrefs, setReaderStyleView, setRow,
  switchRow, tr,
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
    paintStyleButton()
    again()
  }

  // How one writes: the preview, the ready-made styles, then each choice.
  const styleCard = make('div', 'sbox prof-style-sec')
  const styleHead = make('div', 'prof-studio-head sbox-head-row')
  const styleTitleWrap = make('div', 'prof-studio-title')
  const styleIco = make('i', 'sbox-ico')
  styleIco.innerHTML = icon('sparkles')
  styleTitleWrap.append(styleIco, make('i', 'prof-live-dot'), make('h4', '', t.profileStyleTitle))
  styleHead.append(styleTitleWrap)
  if (hasExpressiveStyle(editedStyle)) {
    const resetBtn = textButton('b b-quiet b-sm', t.profileStyleReset, () => saveEdited({ style: null }))
    styleHead.append(resetBtn)
  }
  styleCard.append(styleHead)

  const previewSticky = make('div', 'prof-preview-sticky')
  const repaintPreview = (overrideHex?: string) => {
    const tmp: Profile = { ...edited, color: overrideHex ?? banner }
    previewSticky.replaceChildren(renderDualStudioPreview(tmp, tmp.style))
  }
  repaintPreview()
  styleCard.append(previewSticky)
  const hero = profileCard({ profile: edited, name, handle: realName, photo, banner, save: saveEdited, again, onColour: repaintPreview })

  // 1-click quick presets
  const presetsGrp = make('div', 'prof-style-group')
  presetsGrp.append(make('label', '', t.profileStylePresets))
  presetsGrp.append(stylePresetChips(editedStyle, banner, (pr, style) => {
    friendsProfileState.composerStyleOverride = undefined
    saveEdited({ style: style ?? null, ...(pr.color ? { color: pr.color } : {}) })
  }))
  styleCard.append(presetsGrp)

  const patchStyle = (patch: Partial<ChatStyle>) => {
    const next = cleanChatStyle({ ...editedStyle, ...patch }) ?? null
    friendsProfileState.composerStyleOverride = undefined
    saveEdited({ style: next })
  }

  // Text color effect (plain, solid, alt_char, alt_word, gradient, pill)
  const modeGrp = make('div', 'prof-style-group prof-style-div')
  modeGrp.append(make('label', '', t.profileStyleMode))
  const modeRow = make('div', 'stylepop-chips')
  for (const m of CHAT_COLOR_MODES) {
    const on = (editedStyle.mode ?? 'plain') === m
    const b = textButton(`b b-soft b-sm${on ? ' on' : ''}`, modeLabel(m), () => patchStyle({
      mode: m,
      ...(m === 'alt_char' || m === 'alt_word' || m === 'gradient' ? { color2: editedStyle.color2 ?? defaultSecondaryColor(banner) } : {}),
    }))
    modeRow.append(b)
  }
  modeGrp.append(modeRow)
  styleCard.append(modeGrp)

  // Secondary color swatches when alternating or gradient is active
  if (editedStyle.mode === 'alt_char' || editedStyle.mode === 'alt_word' || editedStyle.mode === 'gradient') {
    const c2Grp = make('div', 'prof-style-group')
    c2Grp.append(make('label', '', t.profileStyleColor2))
    const c2Row = make('div', 'prof-swatches')
    const curC2 = bannerColor(editedStyle.color2 ?? defaultSecondaryColor(banner))
    for (const c of BANNER_COLORS.slice(0, 12)) {
      const sw = make('button', `b b-soft prof-swatch${c.hex === curC2 ? ' on' : ''}`)
      sw.type = 'button'
      paintBanner(sw, c.hex)
      sw.innerHTML = icon('check')
      sw.title = c[lang]
      sw.addEventListener('click', () => patchStyle({ color2: c.hex }))
      c2Row.append(sw)
    }
    c2Grp.append(c2Row)
    styleCard.append(c2Grp)
  }

  // Formatting (WYSIWYG Bold, Italic, Colored Underline, Strike)
  const fmtGrp = make('div', 'prof-style-group')
  fmtGrp.append(make('label', '', t.profileStyleFormat))
  const fmtRow = make('div', 'stylepop-chips')
  const fmts: Array<[keyof Pick<ChatStyle, 'bold' | 'italic' | 'underline' | 'strike'>, string]> = [
    ['bold', t.styleBold],
    ['italic', t.styleItalic],
    ['underline', t.styleUnderline],
    ['strike', t.styleStrike],
  ]
  for (const [k, lbl] of fmts) {
    const b = textButton(`b b-soft b-sm cs-${k}${editedStyle[k] ? ' on' : ''}`, lbl, () => patchStyle({ [k]: !editedStyle[k] }))
    fmtRow.append(b)
  }
  fmtGrp.append(fmtRow)
  styleCard.append(fmtGrp)

  // Fonts (5 voices)
  const fontGrp = make('div', 'prof-style-group')
  fontGrp.append(make('label', '', t.profileStyleFont))
  const fontRow = make('div', 'stylepop-chips')
  for (const f of CHAT_FONTS) {
    const on = (editedStyle.font ?? 'modern') === f
    const b = textButton(`b b-soft b-sm cs-font-${f}${on ? ' on' : ''}`, fontLabel(f), () => patchStyle({ font: f }))
    fontRow.append(b)
  }
  fontGrp.append(fontRow)
  styleCard.append(fontGrp)

  // Inline mIRC / MSN decorations (`« abc »`, `✦ abc ✦`, `[ abc ]`, `:: abc ::`, `» abc`, `// abc`)
  const frGrp = make('div', 'prof-style-group')
  frGrp.append(make('label', '', t.profileStyleFrame))
  const frRow = make('div', 'stylepop-chips')
  for (const fr of CHAT_FRAMES) {
    const on = (editedStyle.frame ?? 'none') === fr
    const b = textButton(`b b-soft b-sm${on ? ' on' : ''}`, frameLabel(fr), () => patchStyle({ frame: fr }))
    frRow.append(b)
  }
  frGrp.append(frRow)
  styleCard.append(frGrp)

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
