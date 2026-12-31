/** Who someone is: faces, avatars, roles and chat styles. */
import { SQUARE, square } from '../../runtime/pictures'
import { play as sound } from '../../runtime/sounds'
import type { Member } from '../../../../shared/protocol'
import { memberDisplayRole, roleDisplayName, stepIn } from '../../../../shared/roles'
import { icon } from '../../icons'
import { textButton } from '../../buttons'
import { setEmojiText } from '../../runtime/emoji-sprites'
import { bannerColor, BANNER_DEFAULT, BANNER_COLORS, bannerGradient, hueColor, huePlace } from '../../../../shared/banners'
import {
  DEFAULT_PROFILE_ID, presetAvatarIndex, type ChatStyleView, isChatStyleView, type ChatStyle, type Profile,
  cleanChatStyle, cleanStyleSign, type MessagePersona, personaFromProfile, type ChatFont, type ChatColorMode,
  CHAT_FRAME_GLYPHS, hasSavedStyle, adaptTextColor, readableOn, STYLE_PRESETS,
  CHAT_EDITOR_COLOR_MODES, CHAT_EDITOR_FONTS, STYLE_MAX_COLORS, STYLE_MAX_SAVED, STYLE_SIGN_SYMBOLS,
  colorizeRun, defaultSecondaryColor, mirrorStyleSign, parseRpSegments, resolveStyleForView, resolveStylePalette,
} from '../../../../shared/profiles'
import { decorateMsgBody, themeChatSurfaces } from '../../chatstyle-ui'
import { botPillEl, early26PillEl, o4bPillEl, teamPillEl, werewolfPillEl } from '../../roles-ui'
import { t, lang } from '../../words'
import { $, addresses, kept, make, net, norm, rooftop } from '../core'
import '../shell'
import type { PhotoCrop } from '../settings/photo-crop'
import {
  accountState, applySettingsSection, avatarPresetSlotOf, avatarTintOf, closeMenu, createAvatar,
  defaultAvatarAsset, home, inboxState, inviteScope, me, menu, online, paint, paintLines, paintSettings, preferredAvatarSrc,
  renderMessageBody, rooms, setTab, shared, showNoticeToast, talkViews, textOf, tr, paintBars, writingIn,
} from '../index'
import type { Composer } from '../chat/composer'
import type { TalkView } from '../chat/talk-view'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const friendsProfileState = {} as {
  lastSyncedServerProfileSig: string
  composerStyleOverride: ChatStyle | null | undefined
  profileMoodDraft: string | null
  avatarsExpanded: boolean
  /** The profile card shows the pictures and the colours in place of the status. */
  photoPanel: boolean
  /** A picture picked and not kept yet: the card shows its frame. */
  photoCrop: PhotoCrop | null
}

// ---- who someone is: a face and a role. Never where they are or what they are doing.

/** A picture, a round gaming portrait for users without one, or the first letter on a plate for servers. */
export function face(name: string, picture: string | undefined, kind = ''): HTMLElement {
  const isRound = kind.includes('round')
  return createAvatar({
    kind: isRound ? 'user' : 'space',
    name,
    src: picture,
    className: kind,
    fallbackLetter: !isRound,
  })
}
/** No photo: one of the bundled anime portraits, consistent for the same name. */
export function defaultAvatar(name: string): string {
  return defaultAvatarAsset(name)
}
/** Deterministic slot (0..7) for a member's ambient glow hue. */
export function tintOf(name: string): number {
  return avatarTintOf(name)
}
/** Deterministic slot (0..AVATAR_PRESETS-1) for a member's default gaming avatar. */
export function avatarSlotOf(name: string): number {
  return avatarPresetSlotOf(name)
}
/**
 * Who someone is here, their step in the room they are seen in (stepIn, the same as the server's): orange its owner,
 * purple a mod; a guest carries a small « guest » tag. A member is in the colour of the text.
 */
type Rank = 'owner' | 'mod' | 'guest' | ''
export function rankIn(member: Member | undefined, room?: string): Rank {
  if (!member) return ''
  // A room's own text is read by the room's steps; elsewhere, the place's.
  const found = room ? rooms().find((one) => one.id === room || textOf(one).channel?.id === room) : undefined
  const step = stepIn(found ?? null, member)
  return step === 'member' ? '' : step
}
export function ranked(el: HTMLElement, rank: Rank): HTMLElement {
  if (rank) el.dataset.rank = rank
  else delete el.dataset.rank
  return el
}
/** The small « guest » tag after a name: someone in without an account, visible to all. */
export function guestTag(rank: Rank): HTMLElement[] {
  return rank === 'guest' ? [make('small', 'guest-tag', t.roleGuest)] : []
}
export function personHead(member: Member | undefined): HTMLElement {
  const head = make('div', 'head')
  const rank = rankIn(member, member?.voice?.channel)
  const disp = member ? memberDisplayRole(member, net.roles) : null
  const matchedRole = disp?.isCustomOrStaff ? net.roles.find((r) => r.id === disp.id) : undefined
  const role = disp?.isCustomOrStaff
    ? (matchedRole ? roleDisplayName(matchedRole, lang === 'fr' ? 'fr' : 'en') : disp.name)
    : (rank === 'owner' ? t.roleOwner : rank === 'mod' ? t.roleMod : rank === 'guest' ? t.roleGuest : '')
  const text = make('span', 'what')
  const selfProf = member?.id === net.me ? activeProfileForContext(false) : undefined
  const shownMemberName = selfProf ? selfProf.name : (member?.name ?? '')
  text.append(ranked(make('b', '', shownMemberName), rank))
  const botMeta = member?.bot ? ((member.online || !!member.voice) ? tr('Bot actif', 'Bot active') : tr('Bot hors ligne', 'Bot offline')) : ''
  const meta = [botMeta, role, member?.clientVersion ?? ''].filter(Boolean).join(' · ')
  if (meta) text.append(make('small', '', meta))
  if (member?.bot) text.append(botPillEl())
  if (member?.rooftopTeam && isTrustedRooftopServer(net.base)) text.append(teamPillEl())
  if (member?.early26) text.append(early26PillEl())
  if (member?.o4b) text.append(o4bPillEl())
  if (member?.werewolf) text.append(werewolfPillEl())
  const ownPhoto = selfProf ? profileAvatarUrl(selfProf) : undefined
  head.append(face(shownMemberName, ownPhoto || resolveAvatarUrl(member?.avatar, 'server'), 'round'), text)
  return head
}
// Account avatar: single source of truth on the front desk (home), synced across all open devices and hosted places.
// PHOTO_DIRTY ('set' | 'clear') is set only for an explicit local change until the server confirms via `self`.
export const PHOTO = 'rooftop.photo'
export const PHOTO_ID = 'rooftop.photoId'
export const PHOTO_HOME = 'rooftop.photoHome'
export const PHOTO_DIRTY = 'rooftop.photoDirty'

function isHostedPlace(base: string): boolean {
  if (!base) return false
  if (shared && base === shared) return true
  try {
    const front = new URL(addresses.front)
    const target = new URL(base)
    const suffix = front.hostname.replace(/^new\./i, '.')
    return target.port === front.port && target.hostname.toLowerCase().endsWith(suffix.toLowerCase()) && target.hostname.toLowerCase() !== front.hostname.toLowerCase()
  } catch { return false }
}

/** True only for official Rooftop-operated servers (never untrusted third-party self-hosted servers). */
export function isTrustedRooftopServer(base: string): boolean {
  if (!base) return false
  try {
    const target = new URL(base)
    const host = target.hostname.toLowerCase()
    if (target.protocol === 'https:' && (host === 'rooftop.gg' || host.endsWith('.rooftop.gg'))) {
      return true
    }
    if (shared) {
      const sharedUrl = new URL(shared)
      if (target.origin === sharedUrl.origin) return true
    }
    if (addresses.front) {
      const front = new URL(addresses.front)
      const fhost = front.hostname.toLowerCase()
      const domain = fhost.startsWith('new.') ? fhost.slice(4) : fhost
      if (
        domain
        && target.protocol === front.protocol
        && target.port === front.port
        && (host === domain || host.endsWith(`.${domain}`))
      ) {
        return true
      }
    }
  } catch { return false }
  return false
}

export const myPhoto = (): string | undefined => {
  const dirty = kept.get(PHOTO_DIRTY)
  if (dirty === 'clear') return undefined
  const local = kept.get(PHOTO)
  const localData = local && local !== 'none' ? local : undefined
  if (dirty === 'set') return localData
  if (accountState.inside && home.profiles.length) {
    const def = home.profiles.find((p) => p.id === DEFAULT_PROFILE_ID)
    if (def) {
      if (!def.avatar) return undefined
      const preset = presetAvatarIndex(def.avatar)
      if (preset !== null) return `assets/avatars/${preset}.webp`
      return kept.get(PHOTO_ID) === def.avatar && localData ? localData : preferredAvatarSrc(home.file(def.avatar))
    }
  }
  if (accountState.inside && home.avatarId !== undefined) {
    if (home.avatarId === null) return undefined
    const preset = presetAvatarIndex(home.avatarId)
    if (preset !== null) return `assets/avatars/${preset}.webp`
    return kept.get(PHOTO_ID) === home.avatarId && localData ? localData : preferredAvatarSrc(home.file(home.avatarId))
  }
  return localData
}
const asData = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(new Error('could not read the picture'))
  reader.readAsDataURL(blob)
})
export const asBlob = (data: string): Blob => {
  const [head = '', body = ''] = data.split(',')
  return new Blob([Uint8Array.from(atob(body), (one) => one.charCodeAt(0))], { type: head.slice(5, head.indexOf(';')) })
}

let avatarGen = 0
let avatarInFlight = 0
let pendingAvatarAck: string | null | undefined = undefined
let avatarRetry: ReturnType<typeof setTimeout> | undefined
let avatarBackoff = 1000

function repaintProfile(): void {
  paint()
  if (inboxState.tab === 'settings' && !document.activeElement?.closest('#settings input')) paintSettings()
}
function scheduleAvatarRetry(delay = avatarBackoff): void {
  if (!kept.get(PHOTO_DIRTY)) return
  clearTimeout(avatarRetry)
  avatarBackoff = Math.min(avatarBackoff * 2, 30_000)
  avatarRetry = setTimeout(() => { void pushMyPhoto(avatarGen) }, delay)
}

/** Flush an explicit local avatar change (set or clear) to home with server confirmation and automatic retry. */
async function pushMyPhoto(gen = avatarGen): Promise<void> {
  const dirty = kept.get(PHOTO_DIRTY)
  if (!dirty || avatarInFlight === gen) return
  if (accountState.inside) {
    if (!home.connected) return
    avatarInFlight = gen
    try {
      let targetId: string | null = null
      if (dirty === 'set') {
        const mine = kept.get(PHOTO)
        if (!mine || mine === 'none') { kept.set(PHOTO_DIRTY, ''); return }
        const uploaded = await home.upload(asBlob(mine), SQUARE, SQUARE)
        if (gen !== avatarGen) return
        targetId = uploaded.id
      }
      if (!home.avatar(targetId)) {
        if (gen === avatarGen) scheduleAvatarRetry()
        return
      }
      if (gen !== avatarGen) return
      if (home.avatarId !== undefined) {
        // Wait for server `self` confirmation before clearing PHOTO_DIRTY (at-least-once delivery across drops).
        pendingAvatarAck = targetId
        scheduleAvatarRetry(15_000)
      } else {
        // Older front desk without `self.avatar`: finish immediately and also push to the current room server.
        kept.set(PHOTO_ID, targetId ?? '')
        kept.set(PHOTO_DIRTY, '')
        kept.set(PHOTO_HOME, '')
        avatarBackoff = 1000
        clearTimeout(avatarRetry)
        if (online()) await carryPhoto(gen)
      }
    } catch (error) {
      console.warn('[photo]', error)
      if (gen === avatarGen) {
        if (avatarBackoff === 1000) showNoticeToast(tr('Échec de l’envoi de la photo', 'Failed to upload photo'), 'warn')
        scheduleAvatarRetry()
      }
    } finally {
      if (avatarInFlight === gen) avatarInFlight = 0
    }
    return
  }
  if (online()) await carryPhoto(gen)
}

/** Reconcile local avatar cache with the front desk's canonical account avatar on welcome or live `self` updates. */
export async function syncFromHomeAvatar(canonical: string | null | undefined): Promise<void> {
  const dirty = kept.get(PHOTO_DIRTY)
  // Server confirmed our pending local change.
  if (dirty && pendingAvatarAck !== undefined && canonical === pendingAvatarAck) {
    pendingAvatarAck = undefined
    kept.set(PHOTO_ID, canonical ?? '')
    kept.set(PHOTO_DIRTY, '')
    kept.set(PHOTO_HOME, '')
    avatarBackoff = 1000
    clearTimeout(avatarRetry)
    repaintProfile()
    if (online() && !isHostedPlace(net.base)) void carryPhoto(avatarGen)
    return
  }
  // Pending local edit from an offline session or dropped socket: flush it now.
  if (dirty) {
    if (avatarInFlight !== avatarGen) {
      pendingAvatarAck = undefined
      await pushMyPhoto(avatarGen)
    }
    return
  }
  // Older front desk that does not advertise welcome.avatar yet: fall back to syncing the current server.
  if (canonical === undefined) {
    if (online()) void carryPhoto(avatarGen)
    return
  }
  // Canonical server state wins: an older device never overwrites home or hosted places with stale cache.
  kept.set(PHOTO_HOME, '')
  if (canonical === null) {
    const had = !!(kept.get(PHOTO) && kept.get(PHOTO) !== 'none') || !!kept.get(PHOTO_ID)
    kept.set(PHOTO, '')
    kept.set(PHOTO_ID, '')
    kept.set(PROFILE_PRESET, '')
    if (had) repaintProfile()
    if (online() && !isHostedPlace(net.base) && me()?.avatar) net.send({ t: 'avatar', file: null })
    return
  }
  const prevId = kept.get(PHOTO_ID)
  const local = kept.get(PHOTO)
  const hasLocal = !!local && local !== 'none'
  const canonicalPreset = presetAvatarIndex(canonical)
  if (prevId !== canonical) {
    kept.set(PHOTO_ID, canonical)
    kept.set(PROFILE_PRESET, canonicalPreset !== null ? String(canonicalPreset) : '')
    repaintProfile()
  }
  if (canonicalPreset === null && (prevId !== canonical || !hasLocal)) {
    const gen = avatarGen
    try {
      const response = await fetch(home.file(canonical))
      if (!response.ok) return
      const data = await asData(await response.blob())
      if (gen !== avatarGen || kept.get(PHOTO_DIRTY) || home.avatarId !== canonical) return
      kept.set(PHOTO, data)
      kept.set(PHOTO_ID, canonical)
      repaintProfile()
    } catch (error) { console.warn('[photo]', error) }
  }
  if (online() && !isHostedPlace(net.base)) void carryPhoto(avatarGen)
}

/** Sync avatar to an external self-hosted server, guest session, or legacy server; hosted places follow home automatically. */
export async function carryPhoto(gen = avatarGen): Promise<void> {
  const self = me()
  if (!self) return
  if (accountState.inside && home.avatarId !== undefined && isHostedPlace(net.base)) return
  if (accountState.inside && !home.connected && !kept.get(PHOTO_DIRTY)) return
  const dirty = kept.get(PHOTO_DIRTY)
  if (dirty === 'clear' || (accountState.inside && home.avatarId === null)) {
    if (self.avatar) net.send({ t: 'avatar', file: null })
    if (!accountState.inside) { kept.set(PHOTO_ID, ''); kept.set(PHOTO_DIRTY, '') }
    return
  }
  const mine = kept.get(PHOTO)
  if (!mine || mine === 'none') {
    if (!accountState.inside && self.avatar && presetAvatarIndex(self.avatar) === null) {
      try {
        const data = await asData(await (await fetch(net.file(self.avatar))).blob())
        if (gen !== avatarGen) return
        kept.set(PHOTO, data)
        kept.set(PHOTO_ID, self.avatar)
        repaintProfile()
      } catch (error) { console.warn('[photo]', error) }
    }
    return
  }
  if (self.avatar && self.avatar === kept.get(PHOTO_ID) && dirty !== 'set') return
  try {
    const sent = await net.upload(asBlob(mine), SQUARE, SQUARE)
    if (gen !== avatarGen) return
    kept.set(PHOTO_ID, sent.id)
    if (!accountState.inside) kept.set(PHOTO_DIRTY, '')
    if (self.avatar !== sent.id) net.send({ t: 'avatar', file: sent.id })
  } catch (error) { console.warn('[photo]', error) }
}
/** The system's own window to pick a picture. */
export function pickPicture(picked: (file: File) => void | Promise<void>): void {
  const input = $<HTMLInputElement>('#picture')
  input.value = ''
  input.onchange = () => { const file = input.files?.[0]; if (file) void picked(file) }
  input.click()
}
export const PROFILE_BANNER = 'rooftop.banner'
export const PROFILE_PRESET = 'rooftop.avatarPreset'
const CHAT_STYLE_VIEW_KEY = 'rooftop.chatstyle.view'
export const AVATAR_PRESETS = 32
export const isLightTheme = (): boolean => document.documentElement.dataset.theme === 'light'
export const readerStyleView = (): ChatStyleView => {
  const raw = kept.get(CHAT_STYLE_VIEW_KEY)
  return isChatStyleView(raw) ? raw : 'full'
}
export function setReaderStyleView(view: ChatStyleView, syncAccount = true): void {
  kept.set(CHAT_STYLE_VIEW_KEY, view)
  if (syncAccount && accountState.account.signedIn) {
    void rooftop.account.save({ prefs: { chatStyleView: view } })
  }
  paintLines()
  paintSettings()
}
friendsProfileState.avatarsExpanded = false
friendsProfileState.photoPanel = false
friendsProfileState.photoCrop = null
friendsProfileState.profileMoodDraft = null
export const AVATAR_PREVIEW_INDICES = [0, 3, 6, 8, 11, 14, 17, 19, 22, 25, 28, 30]
friendsProfileState.composerStyleOverride = undefined
friendsProfileState.lastSyncedServerProfileSig = ''

/** Resolve any avatar token (`preset:N`, full URL, or server/home file ID) to a deduplicated URL. */
export function resolveAvatarUrl(avatar: string | null | undefined, source: 'server' | 'home', fallbackName?: string): string | undefined {
  if (avatar && avatar !== 'none') {
    const preset = presetAvatarIndex(avatar)
    if (preset !== null) return `assets/avatars/${preset}.webp`
    if (/^(data:image\/|assets\/)/.test(avatar)) return avatar
    if (/^https?:\/\//.test(avatar)) return preferredAvatarSrc(avatar)
    return preferredAvatarSrc(source === 'home' ? home.file(avatar) : net.file(avatar))
  }
  return fallbackName ? defaultAvatar(fallbackName) : undefined
}

export function profileAvatarUrl(profile: Profile | undefined): string | undefined {
  if (!profile) return myPhoto()
  if (profile.avatar) return resolveAvatarUrl(profile.avatar, 'home')
  return profile.default && !home.profiles.length ? myPhoto() : undefined
}

export function activeProfileForContext(_inFriend?: boolean): Profile {
  const existing = home.profiles.find((p) => p.id === DEFAULT_PROFILE_ID) ?? home.profiles[0]
  if (existing) return existing
  return {
    id: DEFAULT_PROFILE_ID,
    default: true,
    name: kept.get('rooftop.name') || accountState.account.name || 'Rooftop',
    ...(home.avatarId ? { avatar: home.avatarId } : {}),
    ...(home.mood ? { mood: home.mood } : {}),
    color: bannerColor(kept.get(PROFILE_BANNER)),
  }
}

export function activeMessageStyle(profile: Profile): ChatStyle | undefined {
  return cleanChatStyle(friendsProfileState.composerStyleOverride !== undefined ? friendsProfileState.composerStyleOverride : profile.style)
}

export function prepareOutgoingMessage(rawText: string, inFriend: boolean): { text: string; persona?: MessagePersona } {
  const realHandle = accountState.account.name || kept.get('rooftop.name') || ''
  const chosen = activeProfileForContext(inFriend)
  const style = activeMessageStyle(chosen)
  const needsPersona = (!!chosen.name && chosen.name !== realHandle) || !!style || chosen.color !== BANNER_DEFAULT
  if (!needsPersona) return { text: rawText }
  return { text: rawText, persona: personaFromProfile(chosen, realHandle, style ?? null) }
}

export function syncActiveProfileToServer(): void {
  if (!online() || !net.base || !accountState.account.signedIn) return
  const p = activeProfileForContext(false)
  const realName = accountState.account.name || kept.get('rooftop.name') || p.name
  const targetName = p.name || realName
  const expectedMemberAvatar = p.avatar ?? home.avatarId ?? null
  const selfMember = me()
  const sig = JSON.stringify([net.base, p.id, targetName, p.mood ?? '', p.color])
  const serverMismatch = !!selfMember && (
    (expectedMemberAvatar !== null && selfMember.avatar !== expectedMemberAvatar)
    || selfMember.name !== targetName
    || (selfMember.color ?? '') !== p.color
  )
  if (sig === friendsProfileState.lastSyncedServerProfileSig && !serverMismatch) return
  friendsProfileState.lastSyncedServerProfileSig = sig
  net.setProfile({
    name: targetName,
    avatar: null,
    mood: null,
    color: p.color,
  })
}

export function fontLabel(f: ChatFont): string {
  return f === 'chronicle' ? t.styleFontChronicle : f === 'terminal' ? t.styleFontTerminal : f === 'msn' ? t.styleFontMsn : f === 'impact' ? t.styleFontImpact : t.styleFontModern
}
export function modeLabel(m: ChatColorMode): string {
  return m === 'solid' ? t.styleModeSolid : m === 'alt_char' ? t.styleModeAltChar : m === 'alt_word' ? t.styleModeAltWord : m === 'gradient' ? t.styleModeGradient : m === 'pill' ? t.styleModePill : t.styleModePlain
}

// Keep the native textarea for selection, spellcheck and IME, and render multicolor runs
// in-place behind transparent ink with identical font metrics and inline frame glyphs (zero layout shift).
let composerPersona: MessagePersona | undefined
const MAX_INLINE_WEB_COLOR_CHARS = 800

function syncDraftLayerMetrics(input: HTMLTextAreaElement, layer: HTMLElement): void {
  const cs = getComputedStyle(input)
  layer.style.width = `${input.clientWidth}px`
  layer.style.height = `${input.clientHeight}px`
  layer.style.paddingTop = cs.paddingTop
  layer.style.paddingRight = cs.paddingRight
  layer.style.paddingBottom = cs.paddingBottom
  layer.style.paddingLeft = cs.paddingLeft
  layer.style.fontFamily = cs.fontFamily
  layer.style.fontSize = cs.fontSize
  layer.style.fontWeight = cs.fontWeight
  layer.style.fontStyle = cs.fontStyle
  layer.style.lineHeight = cs.lineHeight
  layer.style.letterSpacing = cs.letterSpacing
  layer.dir = input.dir || 'auto'
  layer.scrollTop = input.scrollTop
  layer.scrollLeft = input.scrollLeft
}

/** The coloured words stay over the ones typed, however the field moves. */
export function wireDraftStyle({ field, dress: { layer } }: Composer): void {
  field.addEventListener('scroll', () => {
    if (layer.hidden) return
    layer.scrollTop = field.scrollTop
    layer.scrollLeft = field.scrollLeft
  }, { passive: true })
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (!layer.hidden) syncDraftLayerMetrics(field, layer) }).observe(field)
}

export function paintDraftStyle({ field: input, dress: { box, layer } }: Composer): void {
  const raw = input.value
  const hasText = raw.length > 0
  box.classList.toggle('has-text', hasText)

  const style = composerPersona?.style
  const light = isLightTheme()
  const surfaces = themeChatSurfaces(light)
  const resolved = style ? resolveStyleForView(style, composerPersona?.color, 'full', light, surfaces) : null

  if (resolved?.pill && hasText) {
    input.style.backgroundColor = resolved.pill.pillBg
    input.style.borderRadius = '8px'
  } else {
    input.style.removeProperty('background-color')
    input.style.removeProperty('border-radius')
  }

  const multicolor = !!(resolved?.expressive && (resolved.mode === 'alt_char' || resolved.mode === 'alt_word' || resolved.mode === 'gradient'))
  if (!multicolor || !hasText || !resolved) {
    input.classList.remove('has-style-layer')
    input.style.removeProperty('--cs-caret')
    layer.hidden = true
    layer.textContent = ''
    layer.classList.remove('cs-underline', 'cs-strike')
    layer.style.removeProperty('--cs-ul')
    return
  }

  const frag = document.createDocumentFragment()
  const perCharMode = resolved.mode === 'alt_char' || resolved.mode === 'gradient'
  let remainingPerChar = MAX_INLINE_WEB_COLOR_CHARS
  for (const seg of parseRpSegments(raw)) {
    if (seg.kind === 'ooc') {
      const s = document.createElement('span')
      s.style.color = 'var(--t3)'
      s.textContent = seg.text
      frag.append(s)
      continue
    }
    if (seg.kind === 'action') {
      const s = document.createElement('span')
      s.style.color = 'var(--t2)'
      s.textContent = seg.text
      frag.append(s)
      continue
    }
    let head = seg.text
    let tail = ''
    if (perCharMode && head.length > remainingPerChar) {
      const chars = Array.from(head)
      if (chars.length > remainingPerChar) {
        head = chars.slice(0, Math.max(0, remainingPerChar)).join('')
        tail = chars.slice(Math.max(0, remainingPerChar)).join('')
        remainingPerChar = 0
      } else {
        remainingPerChar -= chars.length
      }
    } else if (perCharMode) {
      remainingPerChar -= Array.from(head).length
    }
    if (head) {
      const pal = resolveStylePalette(style, composerPersona?.color)
      for (const run of colorizeRun(head, resolved.mode, resolved.primary, resolved.secondary, light, surfaces, pal)) {
        if (!run.color) {
          frag.append(document.createTextNode(run.text))
        } else {
          const span = document.createElement('span')
          span.style.color = run.color
          span.textContent = run.text
          frag.append(span)
        }
      }
    }
    if (tail) {
      const span = document.createElement('span')
      span.style.color = resolved.mode === 'gradient' ? readableOn(resolved.secondary, light, surfaces) : resolved.accent
      span.textContent = tail
      frag.append(span)
    }
  }
  // Keep trailing empty line height identical to <textarea> when the draft ends with a newline.
  if (raw.endsWith('\n')) frag.append(document.createTextNode('\u200b'))

  layer.replaceChildren(frag)
  layer.classList.toggle('cs-underline', resolved.underline)
  layer.classList.toggle('cs-strike', resolved.strike)
  if (resolved.underline) layer.style.setProperty('--cs-ul', resolved.accent)
  else layer.style.removeProperty('--cs-ul')
  layer.hidden = false
  input.style.setProperty('--cs-caret', resolved.accent)
  input.classList.add('has-style-layer')
  syncDraftLayerMetrics(input, layer)
}

/** The style chosen, on the field of a composer: what leaves from it looks as it does there. */
function dressField(say: Composer, prof: Profile, style: ChatStyle | undefined, light: boolean): void {
  const { field: input, dress } = say
  const sig = JSON.stringify([prof.color, style, light, document.documentElement.dataset.palette])
  if (sig === dress.worn) return
  dress.worn = sig
  for (const cls of Array.from(input.classList)) if (cls.startsWith('cs-')) input.classList.remove(cls)
  for (const prop of ['color', 'background-color', 'border-radius', '--cs-ul', '--cs-caret']) input.style.removeProperty(prop)
  let frameOpen = ''
  let frameClose = ''
  let frameColor = ''
  if (style) {
    const surfaces = themeChatSurfaces(light)
    const resolved = resolveStyleForView(style, prof.color, 'full', light, surfaces)
    const sample = make('span')
    decorateMsgBody(sample, composerPersona, 'full', light, surfaces, false, resolved)
    input.classList.add(...Array.from(sample.classList).filter(cls => cls !== 'cs-pill'))
    input.style.setProperty('--cs-ul', sample.style.getPropertyValue('--cs-ul'))
    if (resolved.pill) {
      input.style.color = resolved.pill.pillText
    } else if (resolved.mode !== 'plain') {
      input.style.color = resolved.accent
    }
    frameOpen = resolved.frameOpen.trim()
    frameClose = resolved.frameClose.trim()
    frameColor = resolved.frameColor
  }
  for (const [el, glyph] of [[dress.open, frameOpen], [dress.close, frameClose]] as const) {
    el.textContent = glyph
    el.hidden = !glyph
    if (glyph) el.style.color = frameColor
    else el.style.removeProperty('color')
  }
  dress.box.classList.toggle('has-frame-open', !!frameOpen)
  dress.box.classList.toggle('has-frame-close', !!frameClose)
  say.size()
}

export function togglePauseStyle(): void {
  const prof = activeProfileForContext()
  const cur = activeMessageStyle(prof) ?? {}
  const next = cleanChatStyle({ ...cur, paused: cur.paused ? undefined : true }) ?? null
  friendsProfileState.composerStyleOverride = next
  if (accountState.account.signedIn) home.saveProfile({ id: prof.id, style: next })
  sound('tick')
  paintStyle()
}

/** The style chosen, on every field one writes in and in their bars. */
export function paintStyle(): void {
  const prof = activeProfileForContext()
  const style = activeMessageStyle(prof)
  const isLight = isLightTheme()
  composerPersona = style ? personaFromProfile(prof, '', style) : undefined
  for (const { say } of talkViews) dressField(say, prof, style, isLight)
  paintBars()
}

function renderPreviewBubble(profile: Profile, style: ChatStyle | undefined, sampleText: string, followText?: string): HTMLElement {
  const isLight = isLightTheme()
  const persona = personaFromProfile(profile, accountState.account.name || kept.get('rooftop.name') || '', style ?? null)
  const stage = make('div', 'cs-preview-stage')
  const wrap = make('div', 'cs-preview-line')
  const surfaces = themeChatSurfaces(isLight)
  const av = face(persona.name, profileAvatarUrl(profile), 'round')
  av.style.boxShadow = `0 0 0 2px ${readableOn(profile.color, isLight, surfaces)}`
  const right = make('div', 'cs-preview-right')
  const head = make('div', 'cs-preview-head')
  const nameEl = make('b', '', persona.name)
  nameEl.style.color = readableOn(profile.color, isLight, surfaces)
  head.append(nameEl)
  if (persona.handle && norm(persona.handle) !== norm(persona.name)) {
    head.append(make('span', 'persona-handle', `@${persona.handle}`))
  }
  head.append(make('time', 'cs-preview-time', '21:42'))
  const body = make('span', 'msgtext')
  renderMessageBody(body, sampleText, {
    scope: inviteScope(),
    names: [],
    skipMentions: true,
    style: { persona, view: 'full', isLight, surfaces },
  })
  right.append(head, body)
  wrap.append(av, right)
  stage.append(wrap)
  if (followText) {
    const fLine = make('div', 'cs-preview-line cs-preview-follow')
    const gutter = make('time', 'cs-preview-gutter', '21:42')
    const fBody = make('span', 'msgtext')
    renderMessageBody(fBody, followText, {
      scope: inviteScope(),
      names: [],
      skipMentions: true,
      style: { persona, view: 'full', isLight, surfaces },
      showFrames: false,
    })
    fLine.append(gutter, fBody)
    stage.append(fLine)
  }
  return stage
}

export function renderDualStudioPreview(profile: Profile, style: ChatStyle | undefined): HTMLElement {
  const isLight = isLightTheme()
  const wrap = make('div', 'cs-dual-wrap')
  const grid = make('div', 'cs-dual-grid')

  // Left: live mini voice-stage tile (avatar + colored name + petite phrase)
  const voiceCard = make('div', 'cs-voice-preview')
  voiceCard.append(make('span', 'cs-voice-tag', t.profilePreviewVoice))
  const vSurf = isLight ? '#FCFBF9' : '#141418'
  const vAv = face(profile.name, profileAvatarUrl(profile), 'round')
  vAv.style.boxShadow = `0 0 0 2px ${adaptTextColor(profile.color, isLight, vSurf)}`
  const vMeta = make('div', 'cs-voice-meta')
  const vName = make('b', '', profile.name)
  vName.style.color = adaptTextColor(profile.color, isLight, vSurf)
  vMeta.append(vName)
  const phrase = profile.mood?.trim() || (profile.default ? t.profileSpeaking : '')
  if (phrase) {
    const sm = make('small')
    setEmojiText(sm, phrase)
    vMeta.append(sm)
  }
  voiceCard.append(vAv, vMeta)

  // Right: live 2-message chat preview (inline decoration + wash + RP syntax)
  const chatStage = renderPreviewBubble(profile, style, t.profileStylePreviewText, t.profileStylePreviewFollow)
  grid.append(voiceCard, chatStage)
  wrap.append(grid)

  // Compact RP & express syntax strip so RP features are always visible alongside typography
  const rpStrip = make('div', 'cs-rp-strip')
  rpStrip.append(make('span', 'cs-rp-pill', '*action*'), make('span', 'cs-rp-pill', tr('(( hrp ))', '(( ooc ))')))
  wrap.append(rpStrip)
  return wrap
}

type StyleEditorTab = 'colors' | 'signs' | 'text' | 'styles'
interface SavedStyleEntry { name: string; style: ChatStyle }
const SAVED_STYLES_KEY = 'rooftop.savedStyles.v2'
const styleUiState = {
  tab: 'colors' as StyleEditorTab,
  colorSlot: 0,
  mirror: true,
  signSide: 'prefix' as 'prefix' | 'suffix',
  readerOpen: false,
  undo: [] as Array<ChatStyle | null>,
}

function loadSavedStyles(): SavedStyleEntry[] {
  try {
    const raw = JSON.parse(kept.get(SAVED_STYLES_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    const out: SavedStyleEntry[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const st = cleanChatStyle((item as { style?: unknown }).style)
      const nm = typeof (item as { name?: unknown }).name === 'string' ? (item as { name: string }).name.trim().slice(0, 20) : ''
      if (st && nm) out.push({ name: nm, style: st })
      if (out.length >= STYLE_MAX_SAVED) break
    }
    return out
  } catch {
    return []
  }
}

function saveSavedStyles(list: SavedStyleEntry[]): void {
  kept.set(SAVED_STYLES_KEY, JSON.stringify(list.slice(0, STYLE_MAX_SAVED)))
}

/** Shared Writing Style v2 4-tab studio (used in BOTH Settings > Profile and the composer `+` popover). */
export function renderStyleStudioV2(opts: {
  profile: Profile
  style: ChatStyle | undefined
  onCommit: (next: ChatStyle | null) => void
  onRedraw: () => void
  showReaderToggle?: boolean
}): HTMLElement {
  const { profile, onCommit, onRedraw } = opts
  const curStyle: ChatStyle = { ...(cleanChatStyle(opts.style) ?? {}) }
  const root = make('div', 'stylev2-root')

  const commitWithUndo = (next: ChatStyle | null) => {
    styleUiState.undo.push(cleanChatStyle(curStyle) ?? null)
    if (styleUiState.undo.length > 20) styleUiState.undo.shift()
    onCommit(next)
    sound('tick')
    onRedraw()
  }

  const mutate = (fn: (st: ChatStyle) => void) => {
    const next: ChatStyle = { ...curStyle, colors: curStyle.colors ? [...curStyle.colors] : undefined }
    fn(next)
    commitWithUndo(cleanChatStyle(next) ?? null)
  }

  const ensurePal = (st: ChatStyle): string[] => {
    const pal = resolveStylePalette(st, profile.color)
    st.colors = [...pal]
    delete st.color2
    return st.colors
  }

  // Optional collapsible reader view bar (toggled by header eye button)
  if (opts.showReaderToggle && styleUiState.readerOpen) {
    const rBox = make('div', 'stylepop-reader stylev2-reader')
    const rHead = make('div', 'stylepop-reader-head')
    rHead.append(
      make('small', 'stylepop-lbl', tr('Styles des autres', "Others' styles")),
      make('span', 'stylepop-reader-note', tr('Lecture seule', 'Your view only')),
    )
    const rRow = make('div', 'stylepop-row')
    const curView = readerStyleView()
    const views: Array<[ChatStyleView, string]> = [
      ['full', t.styleViewFull],
      ['subtle', t.styleViewSubtle],
      ['sober', t.styleViewSober],
    ]
    for (const [view, label] of views) {
      const b = make('button', `b b-soft b-sm stylepop-view-btn${curView === view ? ' on' : ''}`, label)
      b.type = 'button'
      b.setAttribute('aria-pressed', curView === view ? 'true' : 'false')
      b.addEventListener('click', () => { setReaderStyleView(view); sound('tick'); onRedraw() })
      rRow.append(b)
    }
    rBox.append(rHead, rRow)
    root.append(rBox)
  }

  // 4-Tab Bar (Couleurs · Signes · Texte · Styles)
  const tabs = make('div', 'stylev2-tabs')
  const tabDefs: Array<[StyleEditorTab, string]> = [
    ['colors', tr('Couleurs', 'Colors')],
    ['signs', tr('Signes', 'Signs')],
    ['text', tr('Texte', 'Text')],
    ['styles', tr('Styles', 'Styles')],
  ]
  for (const [id, lbl] of tabDefs) {
    const b = make('button', `stylev2-tab${styleUiState.tab === id ? ' on' : ''}`, lbl)
    b.type = 'button'
    b.addEventListener('click', () => { styleUiState.tab = id; onRedraw() })
    tabs.append(b)
  }
  root.append(tabs)

  const body = make('div', 'stylev2-body')
  const palette = resolveStylePalette(curStyle, profile.color)

  if (styleUiState.tab === 'colors') {
    const activeSlot = Math.min(styleUiState.colorSlot, palette.length - 1)
    const activeHex = palette[activeSlot] ?? bannerColor(profile.color)

    const pHead = make('div', 'stylev2-sec-head')
    pHead.append(
      make('small', 'stylepop-lbl', tr("Couleurs d'écriture (1 à 3)", 'Writing colors (1 to 3)')),
      make('span', 'stylepop-reader-note', tr('Bannière intacte', 'Banner untouched')),
    )
    body.append(pHead)

    const slots = make('div', 'stylev2-slots')
    palette.forEach((hex, idx) => {
      const slot = make('div', `stylev2-slot${idx === activeSlot ? ' on' : ''}`)
      const dot = make('i', 'stylev2-slot-dot')
      dot.style.background = hex
      slot.append(dot, make('b', '', `C${idx + 1}`))
      if (palette.length > 1) {
        const del = make('button', 'stylev2-slot-del', '×')
        del.type = 'button'
        del.title = tr('Retirer', 'Remove')
        del.addEventListener('click', (e) => {
          e.stopPropagation()
          mutate((st) => {
            const pal = ensurePal(st)
            if (pal.length > 1) pal.splice(idx, 1)
            styleUiState.colorSlot = Math.min(styleUiState.colorSlot, pal.length - 1)
            if (pal.length === 1 && (st.mode === 'gradient' || st.mode === 'alt_word' || st.mode === 'alt_char')) {
              st.mode = 'solid'
            }
          })
        })
        slot.append(del)
      }
      slot.addEventListener('click', () => { styleUiState.colorSlot = idx; onRedraw() })
      slots.append(slot)
    })
    if (palette.length < STYLE_MAX_COLORS) {
      const add = textButton('b b-soft b-sm stylev2-add', tr('+ Couleur', '+ Color'), () => {
        mutate((st) => {
          const pal = ensurePal(st)
          const pool = ['#34E58C', '#38BDF8', '#9E92FF', '#F6D277', '#EC4899']
          const pick = pool.find((c) => !pal.includes(c)) ?? defaultSecondaryColor(pal[0]!)
          pal.push(pick)
          styleUiState.colorSlot = pal.length - 1
          delete st.paused
          if (!st.mode || st.mode === 'plain' || st.mode === 'solid') st.mode = 'gradient'
        })
      })
      slots.append(add)
    }
    if (palette.length > 1) {
      const sw = textButton('b b-soft b-sm stylev2-swap', '⇄', () => {
        mutate((st) => {
          const pal = ensurePal(st)
          const first = pal.shift()
          if (first) pal.push(first)
        })
      })
      sw.title = tr('Faire tourner les couleurs', 'Rotate colors')
      slots.append(sw)
    }
    body.append(slots)

    // 12 quick swatches + free rainbow hue slider
    const swRow = make('div', 'stylepop-swatches stylev2-swatches')
    for (const c of BANNER_COLORS.slice(0, 12)) {
      const on = c.hex === activeHex
      const sw = make('button', `stylepop-swatch${on ? ' on' : ''}`)
      sw.type = 'button'
      sw.style.background = c.hex
      sw.innerHTML = icon('check')
      sw.title = c[lang]
      sw.addEventListener('click', () => {
        mutate((st) => {
          const pal = ensurePal(st)
          pal[activeSlot] = c.hex
          delete st.paused
          if (!st.mode || st.mode === 'plain') st.mode = 'solid'
        })
      })
      swRow.append(sw)
    }
    body.append(swRow)

    const hueWrap = make('div', 'stylev2-hue-row')
    const hue = make('input', 'stylev2-hue') as HTMLInputElement
    hue.type = 'range'
    hue.min = '0'
    hue.max = '360'
    hue.value = String(Math.round(huePlace(activeHex) * 360))
    const hexTag = make('span', 'stylev2-hex', activeHex)
    hue.addEventListener('change', () => {
      const picked = hueColor(Number(hue.value) / 360)
      mutate((st) => {
        const pal = ensurePal(st)
        pal[activeSlot] = picked
        delete st.paused
        if (!st.mode || st.mode === 'plain') st.mode = 'solid'
      })
    })
    hue.addEventListener('input', () => { hexTag.textContent = hueColor(Number(hue.value) / 360) })
    hueWrap.append(hue, hexTag)
    body.append(hueWrap)

    // 3 clean color rhythms (Uni / Dégradé / Par mot)
    body.append(make('small', 'stylepop-lbl', tr('Rendu couleur', 'Color style')))
    const modeRow = make('div', 'stylev2-rhythm')
    const modeLabels: Record<string, string> = {
      solid: tr('Uni', 'Solid'),
      gradient: tr('Dégradé', 'Gradient'),
      alt_word: tr('Par mot', 'By word'),
    }
    for (const m of CHAT_EDITOR_COLOR_MODES) {
      const on = (curStyle.mode ?? 'plain') === m
      const b = textButton(`b b-soft b-sm${on ? ' on' : ''}`, modeLabels[m] ?? modeLabel(m), () => {
        mutate((st) => {
          const pal = ensurePal(st)
          if ((m === 'gradient' || m === 'alt_word') && pal.length < 2) {
            pal.push(defaultSecondaryColor(pal[0]!))
          }
          st.mode = m
          delete st.paused
        })
      })
      modeRow.append(b)
    }
    body.append(modeRow)
  } else if (styleUiState.tab === 'signs') {
    const sHead = make('div', 'stylev2-sec-head')
    sHead.append(
      make('small', 'stylepop-lbl', tr('Tes propres signes', 'Your own signs')),
      make('span', 'stylepop-reader-note', tr('1 par côté · 1× par bloc', '1 per side · once per group')),
    )
    body.append(sHead)

    const pair = make('div', 'stylev2-signs-pair')
    const mkInput = (side: 'prefix' | 'suffix', label: string, val: string) => {
      const wrap = make('label', 'stylev2-sign-box')
      wrap.append(make('span', 'stylev2-sign-lbl', label))
      const inp = make('input', 'stylev2-sign-in') as HTMLInputElement
      inp.type = 'text'
      inp.maxLength = 4
      inp.placeholder = '✦'
      inp.value = val
      inp.addEventListener('focus', () => { styleUiState.signSide = side })
      inp.addEventListener('input', () => {
        const cleaned = cleanStyleSign(inp.value) ?? ''
        inp.value = cleaned
        mutate((st) => {
          delete st.frame
          delete st.paused
          if (side === 'prefix') {
            st.prefix = cleaned || undefined
            if (styleUiState.mirror) st.suffix = cleaned ? mirrorStyleSign(cleaned) : undefined
          } else {
            styleUiState.mirror = false
            st.suffix = cleaned || undefined
          }
        })
      })
      wrap.append(inp)
      return wrap
    }
    pair.append(
      mkInput('prefix', tr('Devant', 'Before'), curStyle.prefix ?? ''),
      make('span', 'stylev2-signs-mid', tr('texte', 'text')),
      mkInput('suffix', tr('Derrière', 'After'), curStyle.suffix ?? ''),
    )
    body.append(pair)

    const mirBtn = make('button', `b b-soft b-sm stylev2-mirror${styleUiState.mirror ? ' on' : ''}`)
    mirBtn.type = 'button'
    mirBtn.textContent = styleUiState.mirror
      ? tr('Miroir auto : ON (« → » · ✦ → ✦)', 'Auto-mirror: ON (« → » · ✦ → ✦)')
      : tr('Miroir auto : OFF', 'Auto-mirror: OFF')
    mirBtn.addEventListener('click', () => {
      styleUiState.mirror = !styleUiState.mirror
      if (styleUiState.mirror && curStyle.prefix) {
        mutate((st) => { st.suffix = mirrorStyleSign(st.prefix!) })
      } else {
        onRedraw()
      }
    })
    body.append(mirBtn)

    const tray = make('div', 'stylev2-sym-tray')
    for (const sym of STYLE_SIGN_SYMBOLS) {
      const on = curStyle.prefix === sym || curStyle.suffix === sym
      const b = textButton(`b b-soft b-sm stylev2-sym${on ? ' on' : ''}`, sym, () => {
        mutate((st) => {
          delete st.frame
          delete st.paused
          if (styleUiState.mirror) {
            st.prefix = sym
            st.suffix = mirrorStyleSign(sym)
          } else if (styleUiState.signSide === 'suffix') {
            st.suffix = sym
          } else {
            st.prefix = sym
          }
        })
      })
      tray.append(b)
    }
    body.append(tray)

    body.append(make('small', 'stylepop-lbl', tr('Couleur des signes', 'Sign color')))
    const scRow = make('div', 'stylepop-chips')
    scRow.append(textButton(`b b-soft b-sm${curStyle.signColor === undefined ? ' on' : ''}`, 'Auto', () => {
      mutate((st) => { delete st.signColor })
    }))
    palette.forEach((hex, idx) => {
      const on = curStyle.signColor === idx
      const btn = make('button', `b b-soft b-sm stylev2-sc${on ? ' on' : ''}`)
      btn.type = 'button'
      const dot = make('i', 'stylev2-sc-dot')
      dot.style.background = hex
      btn.append(dot, make('span', '', `C${idx + 1}`))
      btn.addEventListener('click', () => mutate((st) => { st.signColor = idx }))
      scRow.append(btn)
    })
    scRow.append(textButton('b b-quiet b-sm', tr('Aucun', 'None'), () => {
      mutate((st) => { delete st.prefix; delete st.suffix; delete st.frame })
    }))
    body.append(scRow)
  } else if (styleUiState.tab === 'text') {
    body.append(make('small', 'stylepop-lbl', tr("Police d'écriture", 'Font')))
    const fontGrid = make('div', 'stylev2-fonts')
    for (const f of CHAT_EDITOR_FONTS) {
      const on = (curStyle.font ?? 'modern') === f
      const b = textButton(`b b-soft b-sm cs-font-${f}${on ? ' on' : ''}`, fontLabel(f), () => {
        mutate((st) => { st.font = f === 'modern' ? undefined : f; delete st.paused })
      })
      fontGrid.append(b)
    }
    body.append(fontGrid)

    body.append(make('small', 'stylepop-lbl', tr('Format permanent', 'Permanent format')))
    const fmtRow = make('div', 'stylev2-fmts')
    fmtRow.append(
      textButton(`b b-soft b-sm stylepop-fmt fmt-bold${curStyle.bold ? ' on' : ''}`, t.styleBold, () => {
        mutate((st) => { st.bold = st.bold ? undefined : true; delete st.paused })
      }),
      textButton(`b b-soft b-sm stylepop-fmt fmt-italic${curStyle.italic ? ' on' : ''}`, t.styleItalic, () => {
        mutate((st) => { st.italic = st.italic ? undefined : true; delete st.paused })
      }),
    )
    body.append(
      fmtRow,
      make('span', 'stylepop-reader-help', tr(
        'Souligné et barré restent ponctuels dans un message.',
        'Underline and strike stay per-message in Markdown.',
      )),
    )
  } else {
    // Tab 4: My Saved Styles (max 3) + Remix + Clean Inspirations
    body.append(make('small', 'stylepop-lbl', tr('Mes styles sauvegardés (max 3)', 'My saved styles (max 3)')))
    const saved = loadSavedStyles()
    const svGrid = make('div', 'stylev2-saved')
    saved.forEach((entry, idx) => {
      const cardEl = make('div', 'stylev2-saved-card')
      const dot = make('i', 'prof-preset-dot')
      dot.style.background = entry.style.colors?.[0] ?? profile.color
      const lbl = make('span', '', entry.name)
      const del = make('button', 'stylev2-slot-del', '×')
      del.type = 'button'
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        saved.splice(idx, 1)
        saveSavedStyles(saved)
        onRedraw()
      })
      cardEl.append(dot, lbl, del)
      cardEl.addEventListener('click', () => {
        const next = { ...entry.style }
        delete next.paused
        commitWithUndo(cleanChatStyle(next) ?? null)
      })
      svGrid.append(cardEl)
    })
    if (saved.length < STYLE_MAX_SAVED) {
      const add = textButton('b b-soft b-sm stylev2-saved-add', tr('+ Sauver', '+ Save'), () => {
        const snap = cleanChatStyle({ ...curStyle, paused: undefined })
        if (!snap) return
        saved.push({ name: `Style ${saved.length + 1}`, style: snap })
        saveSavedStyles(saved)
        sound('tick')
        onRedraw()
      })
      svGrid.append(add)
    }
    body.append(svGrid)

    const remix = textButton('b b-soft b-sm stylev2-remix', tr('Remix harmonieux (garde tes signes)', 'Harmonious remix (keeps signs)'), () => {
      mutate((st) => {
        const base = Math.random()
        const count = Math.random() > 0.45 ? 3 : 2
        const spread = 0.11 + Math.random() * 0.1
        st.colors = Array.from({ length: count }, (_, i) => hueColor((base + i * spread) % 1))
        delete st.color2
        st.mode = Math.random() > 0.35 ? 'gradient' : 'alt_word'
        delete st.paused
      })
    })
    body.append(remix)

    const iHead = make('div', 'stylev2-sec-head')
    iHead.append(
      make('small', 'stylepop-lbl', tr('Inspirations', 'Inspirations')),
      make('span', 'stylepop-reader-note', tr('Bannière intacte', 'Banner untouched')),
    )
    body.append(iHead)

    const inspRow = make('div', 'prof-presets-row')
    const hasO4b = Boolean(me()?.o4b || home.inventory.badges.some((b) => b.id === 'o4b'))
    const hasWolf = Boolean(me()?.werewolf || home.inventory.badges.some((b) => b.id === 'werewolf'))
    for (const pr of STYLE_PRESETS) {
      if (pr.id === 'altchar' || pr.id === 'pill') continue
      if (pr.rewardGame === 'out-4-blood' && !hasO4b) continue
      if (pr.rewardGame === 'werewolf' && !hasWolf) continue
      const chip = make('button', 'b b-soft b-sm prof-preset-chip')
      chip.type = 'button'
      const dot = make('i', 'prof-preset-dot')
      dot.style.background = pr.color ?? profile.color
      chip.append(dot, make('span', '', pr[lang]))
      chip.addEventListener('click', () => {
        if (pr.id === 'clean') {
          commitWithUndo(null)
          return
        }
        const next: ChatStyle = { ...(pr.style ?? {}) }
        const cols: string[] = []
        if (pr.color) cols.push(pr.color)
        if (next.color2) cols.push(next.color2)
        if (cols.length) { next.colors = cols; delete next.color2 }
        if (next.frame && next.frame !== 'none') {
          const [o, c] = CHAT_FRAME_GLYPHS[next.frame]
          next.prefix = cleanStyleSign(o)
          next.suffix = cleanStyleSign(c)
          delete next.frame
        }
        delete next.underline
        delete next.strike
        commitWithUndo(cleanChatStyle(next) ?? null)
      })
      inspRow.append(chip)
    }
    body.append(inspRow)
  }

  root.append(body)
  return root
}

/** Header action buttons shared across Popover & Settings (Undo, optional Reader eye, Pause/Resume). */
export function renderStyleHeaderActions(opts: {
  style: ChatStyle | undefined
  onCommit: (next: ChatStyle | null) => void
  onRedraw: () => void
  showReaderToggle?: boolean
}): HTMLElement {
  const wrap = make('div', 'stylev2-actions')
  const paused = opts.style?.paused === true
  if (styleUiState.undo.length) {
    wrap.append(textButton('b b-quiet b-sm', '↶', () => {
      const prev = styleUiState.undo.pop() ?? null
      opts.onCommit(prev)
      sound('tick')
      opts.onRedraw()
    }))
  }
  if (opts.showReaderToggle) {
    const rBtn = make('button', `b b-soft b-sm stylev2-eye${styleUiState.readerOpen ? ' on' : ''}`)
    rBtn.type = 'button'
    const ico = make('i', 'sbox-ico')
    ico.innerHTML = icon('eye')
    rBtn.append(ico, make('span', '', tr('Lecture', 'View')))
    rBtn.addEventListener('click', () => { styleUiState.readerOpen = !styleUiState.readerOpen; opts.onRedraw() })
    wrap.append(rBtn)
  }
  if (hasSavedStyle(opts.style)) {
    wrap.append(textButton(`b b-soft b-sm${paused ? ' on' : ''}`, paused ? tr('Reprendre', 'Resume') : tr('Pause', 'Pause'), () => {
      togglePauseStyle()
      opts.onRedraw()
    }))
  }
  return wrap
}

/** The writing style, tried on the words of the composer it was opened from. */
export function openStyleMenu(view: TalkView, btn: Element): void {
  menu.openFrom(btn, (box) => {
    const content = make('div', 'stylepop-body')
    content.addEventListener('click', (e) => e.stopPropagation())
    box.append(content)
    const paintPop = () => {
      content.replaceChildren()
      const prof = activeProfileForContext()
      const curStyle = activeMessageStyle(prof)
      const isLight = isLightTheme()

      const commit = (next: ChatStyle | null) => {
        friendsProfileState.composerStyleOverride = next
        if (accountState.account.signedIn) home.saveProfile({ id: prof.id, style: next })
        paintStyle()
      }

      const head = make('div', 'stylepop-head')
      head.append(
        make('b', '', t.styleComposerTitle),
        renderStyleHeaderActions({ style: curStyle, onCommit: commit, onRedraw: paintPop, showReaderToggle: true }),
      )
      content.append(head)

      const typed = view.say.field.value.trim()
      const sticky = make('div', 'stylev2-sticky')
      sticky.append(renderPreviewBubble(prof, curStyle, typed || t.profileStylePreviewText))
      content.append(sticky)

      content.append(renderStyleStudioV2({
        profile: prof,
        style: curStyle,
        onCommit: commit,
        onRedraw: paintPop,
        showReaderToggle: true,
      }))

      const foot = make('div', 'stylepop-foot')
      foot.append(make('span', 'stylepop-rp-hint', t.profileRpSyntaxHint))
      if (accountState.account.signedIn) {
        const openBtn = make('button', 'b b-quiet b-sm stylepop-studio', `${t.secProfile} ›`)
        openBtn.type = 'button'
        openBtn.style.color = adaptTextColor(prof.color, isLight, isLight ? '#E2DED5' : '#26262E')
        openBtn.addEventListener('click', () => { closeMenu(); applySettingsSection('profile'); setTab('settings') })
        foot.append(openBtn)
      }
      content.append(foot)
    }
    paintPop()
  }, { tag: 'style', preferAbove: true, returnTo: () => writingIn(view), classes: ['stylemenu'], ariaLabel: t.profileStyleBtn })
}

/** Paints a banner or a swatch with the gradient worked out from one colour. */
export function paintBanner(el: HTMLElement, hex: string): void {
  const g = bannerGradient(hex)
  el.style.setProperty('--banner-top', g.top)
  el.style.setProperty('--banner-mid', g.mid)
  el.style.setProperty('--banner-bottom', g.bottom)
  el.style.setProperty('--banner-tick', g.tick)
}

export async function applyMyPhoto(blob: Blob, preset = ''): Promise<void> {
  const data = await asData(blob)
  avatarGen += 1
  const gen = avatarGen
  pendingAvatarAck = undefined
  avatarBackoff = 1000
  clearTimeout(avatarRetry)
  kept.set(PHOTO, data)
  kept.set(PHOTO_ID, '')
  kept.set(PHOTO_DIRTY, 'set')
  kept.set(PHOTO_HOME, '')
  kept.set(PROFILE_PRESET, preset)
  paintSettings()
  paint()
  await pushMyPhoto(gen)
}
export function changePhoto(): void {
  pickPicture(async (file) => {
    const picture = await square(file).catch(() => null)
    if (!picture) {
      showNoticeToast(tr('Impossible de lire cette image', 'Could not read this image'), 'warn')
      return
    }
    URL.revokeObjectURL(picture.url)
    await applyMyPhoto(picture.blob)
  })
}
export async function pickBuiltInAvatar(index: number): Promise<void> {
  try {
    const res = await fetch(`assets/avatars/${index}.webp`)
    if (!res.ok) return
    const blob = await res.blob()
    const file = new File([blob], `avatar-${index}.webp`, { type: blob.type || 'image/webp' })
    const picture = await square(file).catch(() => null)
    if (!picture) return
    URL.revokeObjectURL(picture.url)
    sound('tick')
    await applyMyPhoto(picture.blob, String(index))
  } catch (error) { console.warn('[avatar:preset]', error) }
}
export function removePhoto(): void {
  avatarGen += 1
  const gen = avatarGen
  pendingAvatarAck = undefined
  avatarBackoff = 1000
  clearTimeout(avatarRetry)
  kept.set(PHOTO, '')
  kept.set(PHOTO_ID, '')
  kept.set(PHOTO_DIRTY, 'clear')
  kept.set(PHOTO_HOME, '')
  kept.set(PROFILE_PRESET, '')
  paintSettings()
  paint()
  void pushMyPhoto(gen)
}
export const photoItems = (): HTMLElement[] => [
  menu.item({ icon: 'image-plus', label: myPhoto() ? t.changePhoto : t.addPhoto, run: changePhoto }),
  ...(myPhoto() ? [menu.item({ icon: 'trash-2', label: t.removePhoto, danger: true, run: removePhoto })] : []),
]
