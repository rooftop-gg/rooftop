/** The profile card, as others see it: what one clicks in it changes there, the photo and its frame, the colour, the name, the status. */
import { play as sound } from '../../runtime/sounds'
import { PRESENCE_STATUSES } from '../../../../shared/home'
import { BANNER_COLORS, hueColor, huePlace } from '../../../../shared/banners'
import {
  adaptTextColor, cleanProfileMood, cleanProfileName, DEFAULT_PROFILE_ID, presetAvatarIndex, PROFILE_MOOD_MAX, PROFILE_NAME_MAX,
  type Profile, type ProfileInput,
} from '../../../../shared/profiles'
import { iconTextButton, plainGlyphButton, textButton } from '../../buttons'
import { icon } from '../../icons'
import { early26BadgeEl, o4bBadgeEl, werewolfBadgeEl } from '../../roles-ui'
import { lang, t } from '../../words'
import { addresses, kept, make } from '../core'
import {
  AVATAR_PRESETS, AVATAR_PREVIEW_INDICES, avatarSlotOf, copyInvite, dropPhotoCrop, friendsProfileState, home, isLightTheme, myPhoto,
  myStatus, paintBanner, photoCropStep, pickBuiltInAvatar, pickMyPhoto, PROFILE_BANNER, PROFILE_PRESET, removePhoto, setMyStatus,
  settingsControlsState, statusLabel, tr,
} from '../index'

export interface ProfileCard {
  profile: Profile
  /** The name shown, and the @handle under it. */
  name: string
  handle: string
  photo: string
  banner: string
  save: (patch: ProfileInput) => void
  again: () => void
  /** The colour under the mouse, for what shows it elsewhere on the page. */
  onColour: (hex: string) => void
}

const BADGES: Record<string, () => HTMLElement> = {
  early26: () => early26BadgeEl('hover'),
  o4b: () => o4bBadgeEl('hover'),
  werewolf: () => werewolfBadgeEl('hover'),
}
const BADGES_SHOWN = 3

export function profileCard(card: ProfileCard): HTMLElement {
  const hero = make('div', 'sbox prof-hero')
  const bannerEl = make('div', 'prof-banner')
  paintBanner(bannerEl, card.banner)
  const image = card.profile.profileBanner
  if (image && /^[a-f0-9]{32}$/.test(image)) {
    const cover = make('img', 'profile-cover')
    cover.alt = ''
    cover.src = home.file(image)
    bannerEl.append(cover)
  }
  const crop = friendsProfileState.photoCrop
  const open = friendsProfileState.photoPanel || !!crop
  const toggle = (): void => {
    if (open) dropPhotoCrop()
    friendsProfileState.photoPanel = !open
    card.again()
  }
  const change = tr('Changer la photo et la couleur', 'Change photo and color')
  const palette = plainGlyphButton('b b-quiet b-icon prof-palette', 'palette', change, toggle)
  palette.title = change
  palette.setAttribute('aria-expanded', String(open))
  bannerEl.append(palette)

  const body = make('div', 'prof-body')
  const face = make('button', 'b b-quiet prof-ava-btn')
  face.type = 'button'
  face.title = change
  face.setAttribute('aria-label', change)
  face.setAttribute('aria-expanded', String(open))
  const photo = make('img', 'face round prof-ava')
  photo.src = card.photo
  photo.alt = card.name
  const badge = make('span', 'prof-ava-cam')
  badge.innerHTML = icon('image-plus')
  face.append(photo, badge)
  face.addEventListener('click', toggle)
  body.append(face, identity(card))

  hero.append(bannerEl, body)
  if (crop) hero.append(photoCropStep(crop, card.name, card.again))
  else if (open) hero.append(photoPanel(card, bannerEl))
  else hero.append(presence(card))
  return hero
}

/** The name and what goes with it, or the box to change it. */
function identity(card: ProfileCard): HTMLElement {
  const info = make('div', 'prof-info')
  const state = settingsControlsState
  const close = (): void => { state.profileEditingName = false; state.profileNameDraft = ''; state.profileNameNote = ''; card.again() }
  if (state.profileEditingName) {
    const form = make('form', 'prof-name-form')
    const input = make('input', 'prof-name-in')
    input.value = state.profileNameDraft || card.name
    input.placeholder = t.profileDisplayName
    input.setAttribute('aria-label', t.profileDisplayName)
    input.maxLength = PROFILE_NAME_MAX
    input.spellcheck = false
    input.autocomplete = 'off'
    input.addEventListener('input', () => { state.profileNameDraft = input.value; state.profileNameNote = '' })
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close() } })
    const ok = make('button', 'b b-main b-sm', 'OK')
    ok.type = 'submit'
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const next = cleanProfileName(input.value)
      if (!next) {
        state.profileNameNote = tr('Le nom ne peut pas être vide.', 'Name cannot be empty.')
        card.again()
        return
      }
      close()
      if (next !== card.name) card.save({ name: next })
    })
    form.append(input, ok, plainGlyphButton('b b-quiet b-icon b-sm', 'x', t.cancel, close))
    info.append(form, state.profileNameNote
      ? make('p', 'bad prof-err', state.profileNameNote)
      : make('small', 'prof-hint', tr('32 caractères au plus. Ton @identifiant ne change pas.', '32 characters at most. Your @handle does not change.')))
    return info
  }
  const rename = (): void => { state.profileEditingName = true; state.profileNameDraft = card.name; state.profileNameNote = ''; card.again() }
  const line = make('div', 'prof-title-row')
  const shown = make('b', 'prof-name prof-name-editable', card.name)
  shown.style.color = adaptTextColor(card.banner, isLightTheme())
  shown.title = t.profileEdit
  shown.addEventListener('click', rename)
  line.append(shown)
  for (const owned of home.inventory.badges.filter((b) => b.equipped && Object.hasOwn(BADGES, b.id)).slice(0, BADGES_SHOWN)) line.append(BADGES[owned.id]!())
  line.append(iconTextButton('b b-soft b-sm prof-edit-btn', 'pencil', t.profileEdit, rename))
  const handle = make('div', 'prof-handle-row')
  const copy = textButton('b b-soft b-sm prof-copy', t.myLink, () => copyInvite(copy, t.myLink, `${addresses.site}/i/@${encodeURIComponent(card.handle)}`))
  handle.append(make('span', 'prof-handle', `@${card.handle}`), copy)
  info.append(line, handle)
  return info
}

/** The few words under the name, the status, and the bio from before the two became one. */
function presence(card: ProfileCard): HTMLElement {
  const box = make('div', 'prof-presence')
  const before = card.profile.mood ?? ''
  const form = make('form', 'prof-mood')
  const input = make('input', 'prof-mood-in')
  input.value = friendsProfileState.profileMoodDraft ?? before
  input.maxLength = PROFILE_MOOD_MAX
  input.placeholder = t.moodPlaceholder
  input.autocomplete = 'off'
  input.setAttribute('aria-label', t.moodLabel)
  const ok = make('button', 'b b-main b-sm', 'OK')
  ok.type = 'submit'
  const draft = (): void => {
    friendsProfileState.profileMoodDraft = input.value === before ? null : input.value
    ok.hidden = input.value === before
  }
  draft()
  input.addEventListener('input', draft)
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ok.hidden) { e.preventDefault(); e.stopPropagation(); input.value = before; draft() } })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    friendsProfileState.profileMoodDraft = null
    const next = cleanProfileMood(input.value)
    if (next === before) card.again()
    else card.save({ mood: next || null })
  })
  form.append(input, ok)

  const current = myStatus()
  const seg = make('div', 'seg')
  seg.setAttribute('role', 'radiogroup')
  seg.setAttribute('aria-label', t.statusTitle)
  for (const status of PRESENCE_STATUSES) {
    const pick = make('button', 'b b-tab b-sm')
    pick.type = 'button'
    pick.setAttribute('role', 'radio')
    pick.setAttribute('aria-checked', String(current === status))
    if (status === 'busy') pick.title = t.statusBusyAbout
    pick.append(make('i', `sdot sdot-${status}`), make('span', '', statusLabel(status)))
    pick.addEventListener('click', () => { setMyStatus(status); sound('tick') })
    seg.append(pick)
  }
  box.append(form, seg)
  return box
}

/** The photo and the colour, side by side. */
function photoPanel(card: ProfileCard, bannerEl: HTMLElement): HTMLElement {
  const box = make('div', 'prof-panel')
  const left = make('div', 'prof-panel-part')
  const acts = make('div', 'prof-panel-acts')
  acts.append(iconTextButton('b b-main b-sm', 'image-plus', t.profileUpload, () => pickMyPhoto(card.again)))
  if (myPhoto()) acts.append(iconTextButton('b b-soft b-sm prof-photo-out', 'trash-2', tr('Retirer', 'Remove'), () => { removePhoto(); card.again() }))
  left.append(make('b', '', 'Photo'), acts, avatars(card))

  const right = make('div', 'prof-panel-part')
  right.append(make('b', '', tr('Couleur de ta carte et de ton nom', 'Color of your card and name')), ...colours(card, bannerEl))
  const banners = make('div', 'prof-panel-acts')
  banners.append(iconTextButton('b b-soft b-sm prof-banner-pick', 'image-plus', tr('Bannière du profil', 'Profile banner'), () => pickMyPhoto(card.again, true)))
  if (card.profile.profileBanner) banners.append(iconTextButton('b b-soft b-sm prof-banner-out', 'trash-2', tr('Retirer', 'Remove'), () => card.save({ profileBanner: null })))
  right.append(banners)
  const done = make('div', 'prof-panel-end')
  done.append(textButton('b b-soft b-sm prof-panel-done', tr('Terminé', 'Done'), () => { friendsProfileState.photoPanel = false; card.again() }))
  right.append(done)
  box.append(left, right)
  return box
}

/** The ready-made pictures: twelve, or all of them. */
function avatars(card: ProfileCard): HTMLElement {
  const { name } = card
  const grid = make('div', 'prof-grid')
  const editedPresetIdx = presetAvatarIndex(card.profile.avatar)
  const activePreset = kept.get(PROFILE_PRESET)
  const fallbackIdx = myPhoto() ? -1 : avatarSlotOf(name)
  let activeAvatarIdx = -1
  for (let i = 0; i < AVATAR_PRESETS; i++) {
    if (editedPresetIdx === i || activePreset === String(i) || (!myPhoto() && fallbackIdx === i)) {
      activeAvatarIdx = i
      break
    }
  }
  const visibleAvatarIndices = friendsProfileState.avatarsExpanded
    ? Array.from({ length: AVATAR_PRESETS }, (_, i) => i)
    : activeAvatarIdx >= 0 && !AVATAR_PREVIEW_INDICES.includes(activeAvatarIdx)
      ? [activeAvatarIdx, ...AVATAR_PREVIEW_INDICES.slice(0, AVATAR_PREVIEW_INDICES.length - 1)]
      : AVATAR_PREVIEW_INDICES
  for (const i of visibleAvatarIndices) {
    const pick = make('button', 'b b-soft prof-preset')
    pick.type = 'button'
    const selected = i === activeAvatarIdx
    pick.classList.toggle('on', selected)
    pick.setAttribute('aria-pressed', String(selected))
    pick.setAttribute('aria-label', `${t.profileAvatars} ${i + 1}`)
    const img = make('img') as HTMLImageElement
    img.src = `assets/avatars/${i}.webp`
    img.alt = ''
    img.draggable = false
    const checkBadge = make('span', 'prof-preset-check')
    checkBadge.setAttribute('aria-hidden', 'true')
    checkBadge.innerHTML = icon('check')
    pick.append(img, checkBadge)
    pick.addEventListener('click', () => {
      void pickBuiltInAvatar(i)
    })
    grid.append(pick)
  }
  const wrap = make('div', 'prof-avatars')
  const more = textButton('b b-quiet b-sm prof-link prof-avatars-more', friendsProfileState.avatarsExpanded ? t.avatarsShowLess : tr('Voir les 32 avatars', 'See all 32 avatars'), () => {
    friendsProfileState.avatarsExpanded = !friendsProfileState.avatarsExpanded
    card.again()
  })
  more.setAttribute('aria-expanded', String(friendsProfileState.avatarsExpanded))
  wrap.append(grid, more)
  return wrap
}

/** The 24 colours, and any other on the bar: shown on the card under the mouse, kept at the click. */
function colours(card: ProfileCard, bannerEl: HTMLElement): HTMLElement[] {
  const { banner } = card
  let current = banner
  const showOnCard = (hex: string | null) => { paintBanner(bannerEl, hex ?? current); card.onColour(hex ?? current) }
  const keepColor = (hex: string) => { current = hex; card.save({ color: hex }) }
  const swatches = make('div', 'prof-swatches')
  for (const c of BANNER_COLORS) {
    const sw = make('button', 'b b-soft prof-swatch')
    sw.type = 'button'
    paintBanner(sw, c.hex)
    sw.innerHTML = icon('check')
    const on = c.hex === banner
    sw.classList.toggle('on', on)
    sw.setAttribute('aria-pressed', String(on))
    sw.setAttribute('aria-label', c[lang])
    sw.title = c[lang]
    sw.addEventListener('pointerenter', () => showOnCard(c.hex))
    sw.addEventListener('focus', () => showOnCard(c.hex))
    sw.addEventListener('pointerleave', () => showOnCard(null))
    sw.addEventListener('blur', () => showOnCard(null))
    sw.addEventListener('click', () => keepColor(c.hex))
    swatches.append(sw)
  }
  const free = !BANNER_COLORS.some((c) => c.hex === banner)
  const hueRow = make('div', 'prof-hue-row')
  const hue = make('div', 'prof-hue')
  hue.classList.toggle('on', free)
  hue.tabIndex = 0
  hue.setAttribute('role', 'slider')
  hue.setAttribute('aria-label', tr('Couleur libre', 'Custom color'))
  hue.setAttribute('aria-valuemin', '0')
  hue.setAttribute('aria-valuemax', '360')
  const mark = make('i')
  hue.append(mark)
  let place = free ? huePlace(banner) : 0
  const setPlace = (x: number) => { place = x; mark.style.left = `${x * 100}%`; hue.setAttribute('aria-valuenow', String(Math.round(x * 360))) }
  setPlace(place)
  const at = (e: PointerEvent) => { const r = hue.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) }
  let dragging = false
  const cancelDrag = () => {
    if (!dragging) return
    dragging = false
    window.removeEventListener('blur', cancelDrag)
    const isFree = !BANNER_COLORS.some((c) => c.hex === current)
    hue.classList.toggle('on', isFree)
    setPlace(isFree ? huePlace(current) : 0)
    showOnCard(null)
  }
  hue.addEventListener('pointerdown', (e) => {
    hue.setPointerCapture(e.pointerId)
    dragging = true
    window.addEventListener('blur', cancelDrag)
    hue.classList.add('on')
    setPlace(at(e))
    showOnCard(hueColor(place))
  })
  hue.addEventListener('pointermove', (e) => {
    if (dragging) setPlace(at(e))
    showOnCard(hueColor(dragging ? place : at(e)))
  })
  hue.addEventListener('pointerup', (e) => {
    if (!dragging) return
    dragging = false
    window.removeEventListener('blur', cancelDrag)
    if (hue.hasPointerCapture(e.pointerId)) hue.releasePointerCapture(e.pointerId)
    keepColor(hueColor(place))
  })
  hue.addEventListener('pointercancel', cancelDrag)
  hue.addEventListener('lostpointercapture', cancelDrag)
  hue.addEventListener('pointerleave', () => { if (!dragging) showOnCard(null) })
  hue.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!step) return
    e.preventDefault()
    setPlace((Math.round(place * 72) + step + 72) % 72 / 72)
    current = hueColor(place)
    kept.set(PROFILE_BANNER, current)
    home.saveProfile({ id: DEFAULT_PROFILE_ID, color: current })
    hue.classList.add('on')
    for (const sw of swatches.querySelectorAll('.prof-swatch.on')) { sw.classList.remove('on'); sw.setAttribute('aria-pressed', 'false') }
    showOnCard(null)
  })
  hueRow.append(hue)
  return [swatches, hueRow]
}
