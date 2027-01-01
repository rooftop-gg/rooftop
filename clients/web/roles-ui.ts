/**
 * Unified Roles & Channel Access UI (Paramètres du serveur › Rôles, Manage › Accès, quick role pills, badges).
 * Uses the WoW item rarity palette from `shared/roles.ts` (`#FF8000` Legendary → `#9D9D9D` Poor).
 */
import type { Channel, ClientMessage, Member, Role } from '../../shared/protocol'
import {
  CUSTOM_ROLE_SWATCHES,
  DEFAULT_MEMBER_PERMS,
  PERM,
  PERM_GROUPS,
  ROLE_BADGE_MAX,
  ROLE_NAME_MAX,
  ROLE_TEMPLATES,
  SYSTEM_ROLE_IDS,
  WOW_RARITY,
  accessCell,
  accessWho,
  canAssignRoleTo,
  canIn,
  canManageRole,
  cleanRoleBadge,
  cleanRoleName,
  mayChangeAccess,
  memberDisplayRole,
  roleDisplayName,
  toggledRoleIds,
  type AccessWho,
  type DisplayRole,
} from '../../shared/roles'
import { icon } from './icons'
import { textButton } from './buttons'
import { tr } from './words'
import { cellLock, heldCount, isChanged, pendingCount, pendingUpdates, pruneDraft, roleLock, shownPerms, TABLE_BITS, toggleDraft, type PermDraft, type RoleLock } from './roles-matrix'

export type RoleLang = 'fr' | 'en'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return `rgba(157,157,157,${alpha})`
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

export function roleGlyphHtml(kind: 'crown' | 'shield' | '' | undefined, size = 12): string {
  if (kind === 'crown') {
    return `<svg viewBox="0 0 16 12" width="${size}" height="${Math.round(size * 0.75)}" fill="currentColor" aria-hidden="true"><path d="M1 10.5L0 2.5L4.5 6L8 1L11.5 6L16 2.5L15 10.5H1Z"/></svg>`
  }
  if (kind === 'shield') {
    return `<svg viewBox="0 0 14 16" width="${Math.round(size * 0.875)}" height="${size}" fill="currentColor" aria-hidden="true"><path d="M7 0.5L13 3V7.8C13 11.7 10.4 14.5 7 15.6C3.6 14.5 1 11.7 1 7.8V3L7 0.5Z"/></svg>`
  }
  return ''
}

const EARLY_26_FRONT = 'assets/badges/early26-front-r-32px.png'
const EARLY_26_HOVER = 'assets/badges/early26-flip-hover-32px.webp'
const EARLY_26_SPIN = 'assets/badges/early26-spin-64px.webp'
const O4B_FRONT = 'assets/badges/o4b-front-32px.png'
const O4B_HOVER = 'assets/badges/o4b-flip-hover-32px.webp'
const O4B_SPIN = 'assets/badges/o4b-spin-64px.webp'
const WOLF_FRONT = 'assets/badges/werewolf-front-32px.png'
const WOLF_HOVER = 'assets/badges/werewolf-flip-hover-32px.webp'
const WOLF_SPIN = 'assets/badges/werewolf-spin-64px.webp'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function early26Title(): string {
  return tr(
    "Badge Early Adopter '26 : offert après 10 min en vocal à deux avant 2027 (Inventaire & Loots)",
    "Early Adopter '26 badge: earned after 10+ min in voice together before 2027 (Loot & Inventory)",
  )
}

function o4bTitle(): string {
  return tr(
    'Badge Out 4 Blood (O4B) : débloqué en réussissant un succès dans le jeu Out 4 Blood (onglet Jeux)',
    'Out 4 Blood (O4B) badge: unlocked by earning an achievement in Out 4 Blood (Games tab)',
  )
}

/** Compact pixel-art Out 4 Blood badge (static O4B at rest; flips to zombie on hover or loops continuously on profile cards). */
export function o4bBadgeEl(mode: 'hover' | 'spin' = 'hover', hoverTarget?: HTMLElement): HTMLImageElement {
  const img = el('img', `o4b-badge is-${mode}`)
  const reduce = prefersReducedMotion()
  img.src = mode === 'spin' && !reduce ? O4B_SPIN : O4B_FRONT
  img.width = 20
  img.height = 20
  img.decoding = 'async'
  img.alt = 'Out 4 Blood'
  img.title = o4bTitle()
  if (mode === 'hover' && hoverTarget) {
    hoverTarget.addEventListener('pointerenter', () => {
      if (!prefersReducedMotion()) img.src = O4B_HOVER
    })
    hoverTarget.addEventListener('pointerleave', () => {
      img.src = O4B_FRONT
    })
  }
  return img
}

/** Labeled Out 4 Blood reward pill with the continuously flipping pixel-art badge for profile cards. */
export function o4bPillEl(): HTMLElement {
  const pill = el('span', 'o4b-pill')
  pill.title = o4bTitle()
  pill.append(o4bBadgeEl('spin'), el('span', '', 'Out 4 Blood'))
  return pill
}

function werewolfTitle(): string {
  return tr(
    'Badge Werewolf : débloqué en réussissant un succès dans le jeu Werewolf (onglet Jeux)',
    'Werewolf badge: unlocked by earning an achievement in Werewolf (Games tab)',
  )
}

/** Compact pixel-art Werewolf badge (static Wolf at rest; flips to Full Moon on hover or loops continuously on profile cards). */
export function werewolfBadgeEl(mode: 'hover' | 'spin' = 'hover', hoverTarget?: HTMLElement): HTMLImageElement {
  const img = el('img', `wolf-badge is-${mode}`)
  const reduce = prefersReducedMotion()
  img.src = mode === 'spin' && !reduce ? WOLF_SPIN : WOLF_FRONT
  img.width = 20
  img.height = 20
  img.decoding = 'async'
  img.alt = 'Werewolf'
  img.title = werewolfTitle()
  if (mode === 'hover' && hoverTarget) {
    hoverTarget.addEventListener('pointerenter', () => {
      if (!prefersReducedMotion()) img.src = WOLF_HOVER
    })
    hoverTarget.addEventListener('pointerleave', () => {
      img.src = WOLF_FRONT
    })
  }
  return img
}

/** Labeled Werewolf reward pill with the continuously flipping pixel-art badge for profile cards. */
export function werewolfPillEl(): HTMLElement {
  const pill = el('span', 'wolf-pill')
  pill.title = werewolfTitle()
  pill.append(werewolfBadgeEl('spin'), el('span', '', 'Werewolf'))
  return pill
}

/** Compact pixel-art Early Adopter '26 badge (static R at rest; flips to 1st on hover or loops continuously on profile cards). */
export function early26BadgeEl(mode: 'hover' | 'spin', hoverTarget?: HTMLElement): HTMLImageElement {
  const img = el('img', `early26-badge is-${mode}`)
  const reduce = prefersReducedMotion()
  img.src = mode === 'spin' && !reduce ? EARLY_26_SPIN : EARLY_26_FRONT
  img.width = 20
  img.height = 20
  img.decoding = 'async'
  img.alt = "Early Adopter '26"
  img.title = early26Title()
  if (mode === 'hover' && hoverTarget) {
    hoverTarget.addEventListener('pointerenter', () => {
      if (!prefersReducedMotion()) img.src = EARLY_26_HOVER
    })
    hoverTarget.addEventListener('pointerleave', () => {
      img.src = EARLY_26_FRONT
    })
  }
  return img
}

/** Labeled Early Adopter '26 pill with the continuously flipping pixel-art badge for profile popovers. */
export function early26PillEl(): HTMLElement {
  const pill = el('span', 'early26-pill')
  pill.title = early26Title()
  pill.append(early26BadgeEl('spin'), el('span', '', "Early Adopter '26"))
  return pill
}

/** Server-verified Official badge (Support Rooftop) with verified shield icon. */
export function officialBadgeEl(): HTMLElement {
  const pill = el('span', 'official-badge')
  pill.title = tr('Compte officiel Rooftop vérifié', 'Verified official Rooftop account')
  const ico = el('i', 'verified-shield')
  ico.innerHTML = icon('shield')
  pill.append(ico, el('span', '', tr('Officiel', 'Official')))
  return pill
}

/** Compact server-verified Rooftop Team shield icon (never truncates usernames; full label lives on profile cards). */
export function teamBadgeEl(): HTMLElement {
  const pill = el('span', 'team-badge')
  const tip = tr("Membre vérifié de l'équipe Rooftop", 'Verified Rooftop team member')
  pill.title = tip
  pill.setAttribute('aria-label', tip)
  const ico = el('i', 'verified-shield')
  ico.innerHTML = icon('shield')
  pill.append(ico)
  return pill
}

/** Dedicated BOT badge shown next to automated bot accounts across chat, members list, and cards. */
export function botBadgeEl(): HTMLElement {
  const pill = el('span', 'bot-badge')
  pill.title = tr('Compte bot automatisé', 'Automated bot account')
  const ico = el('i', 'bot-glyph')
  ico.innerHTML = icon('bot')
  pill.append(ico, el('span', '', 'BOT'))
  return pill
}

/** Full verified pill for profile cards / friend menus. */
export function officialPillEl(): HTMLElement {
  const pill = el('span', 'official-pill')
  pill.title = tr('Compte officiel Rooftop vérifié', 'Verified official Rooftop account')
  const ico = el('i', 'verified-shield')
  ico.innerHTML = icon('shield')
  pill.append(ico, el('span', '', tr('Compte officiel Rooftop vérifié', 'Verified official Rooftop account')))
  return pill
}

/** Full verified Rooftop Team pill for profile cards / member popovers. */
export function teamPillEl(): HTMLElement {
  const pill = el('span', 'team-pill')
  pill.title = tr("Membre vérifié de l'équipe Rooftop", 'Verified Rooftop team member')
  const ico = el('i', 'verified-shield')
  ico.innerHTML = icon('shield')
  pill.append(ico, el('span', '', tr('Membre vérifié · Team Rooftop', 'Verified · Rooftop Team')))
  return pill
}

/** Full BOT pill for profile cards / member popovers. */
export function botPillEl(): HTMLElement {
  const pill = el('span', 'bot-pill')
  pill.title = tr('Compte bot automatisé', 'Automated bot account')
  const ico = el('i', 'bot-glyph')
  ico.innerHTML = icon('bot')
  pill.append(ico, el('span', '', tr('Bot automatisé', 'Automated bot')))
  return pill
}

/** Single compact role marker (crown, shield, or short tinted pill) placed beside a username. */
export function roleBadgeEl(display: DisplayRole): HTMLElement | null {
  if (display.icon === 'crown' || display.icon === 'shield') {
    const ic = el('i', 'rb-icon')
    ic.style.color = display.color
    ic.title = display.name
    ic.innerHTML = roleGlyphHtml(display.icon, 12)
    return ic
  }
  if (display.badge) {
    const label = display.id === 'guest' ? tr('INVITÉ', 'GUEST') : display.badge
    const pill = el('span', 'rb-pill', label)
    pill.style.color = display.color
    pill.style.background = hexToRgba(display.color, 0.16)
    pill.style.borderColor = hexToRgba(display.color, 0.34)
    pill.title = display.name
    return pill
  }
  return null
}

/**
 * Clean member-list role marker: section headers already state hoisted roles (`OWNER`, `ADMIN`, `MOD`, `HELPER`),
 * and Rooftop Team members already carry a verified shield. Keep only the Owner star (with accessible label)
 * and the `GUEST` pill for unhoisted guests so member lists stay clutter-free and never double-stack shields.
 */
export function memberListRoleBadgeEl(display: DisplayRole): HTMLElement | null {
  if (display.icon === 'crown') {
    const ic = el('i', 'rb-icon')
    ic.style.color = display.color
    const label = tr('Propriétaire du serveur', 'Server owner')
    ic.title = label
    ic.setAttribute('role', 'img')
    ic.setAttribute('aria-label', label)
    ic.innerHTML = icon('star')
    return ic
  }
  if (display.id === 'guest') {
    const pill = el('span', 'rb-pill', tr('INVITÉ', 'GUEST'))
    pill.style.color = display.color
    pill.style.background = hexToRgba(display.color, 0.16)
    pill.style.borderColor = hexToRgba(display.color, 0.34)
    pill.title = display.name
    return pill
  }
  return null
}

export interface RolesUiDeps {
  lang: () => RoleLang
  tr: (fr: string, en: string) => string
  serverName: () => string
  me: () => Member | undefined
  roles: () => readonly Role[]
  members: () => Member[]
  send: (msg: ClientMessage) => void
  makeAvatar: (m: Member) => HTMLElement
  previewRoleId: () => string | null
  setPreviewRoleId: (id: string | null) => void
  /** Leaves the settings window (« Voir comme ce rôle » shows the server itself). */
  close: () => void
}

function memberCountFor(role: Role, members: readonly Member[]): number {
  const active = members.filter((m) => !m.left && !m.banned && !m.bot)
  if (role.isDefault) return active.filter((m) => m.player !== false).length
  if (role.id === SYSTEM_ROLE_IDS.OWNER) return active.filter((m) => m.admin || m.roleIds?.includes('owner')).length
  return active.filter((m) => m.roleIds?.includes(role.id) || (role.id === SYSTEM_ROLE_IDS.MOD && m.mod && !m.roleIds?.length)).length
}

export interface RolesPanelController {
  /** The editor itself, drawn: the settings window puts it in its « Rôles » tab. */
  panel(): HTMLElement
  readonly host: HTMLElement
  /** What to show first: a role, or whose roles to change. */
  focus(at: { role?: string; member?: string }): void
  /** The window closed: what was not saved is dropped. */
  reset(): void
  sync(): void
  clearPendingCreate(): void
  isOpen(): boolean
}

const BASE_RARITY_SWATCHES = [
  WOW_RARITY.legendary,
  WOW_RARITY.epic,
  WOW_RARITY.rare,
  WOW_RARITY.uncommon,
  WOW_RARITY.common,
  WOW_RARITY.poor,
]

interface PermsEditorArgs {
  deps: RolesUiDeps
  /** In their order of rank, the highest first. */
  roles: Role[]
  members: Member[]
  self: Member | undefined
  draft: PermDraft
  compare: boolean
  picked: Role
  redraw: () => void
}

/**
 * The permissions editor (`Paramètres du serveur › Rôles › Permissions`):
 * default view edits one role at a time with grouped toggle switches; « Comparer » opens the full side-by-side matrix.
 * Both views share the same staged draft until « Enregistrer ».
 */
function buildPermsEditor(a: PermsEditorArgs): HTMLElement {
  const { deps, roles, members, self, draft, picked } = a
  const lang = deps.lang()
  const wrap = el('div', `rl-matrix${a.compare ? ' compare' : ' single'}`)
  const lockOf = new Map<string, RoleLock>(roles.map((r) => [r.id, roleLock(self, r, roles)]))
  const lockWord = (lock: RoleLock): string =>
    lock === 'owner' ? deps.tr('Le Propriétaire garde tous les droits.', 'The Owner keeps every right.')
      : lock === 'rank' ? deps.tr('Rôle égal ou supérieur au tien.', 'A role equal to or above yours.')
        : lock === 'noperm' ? deps.tr('Il te faut le droit de gérer les rôles.', 'You need the right to manage roles.')
          : lock === 'unheld' ? deps.tr("Tu n'as pas ce droit toi-même.", "You don't hold this right yourself.")
            : ''
  const lockAt = (role: Role, bit: number): RoleLock => cellLock(self, role, bit, roles, lockOf.get(role.id) ?? '')
  const flip = (role: Role, bit: number): void => {
    if (lockAt(role, bit)) return
    toggleDraft(draft, role, bit)
    a.redraw()
  }

  if (a.compare) {
    // Full side-by-side matrix view (audit / multi-role comparison)
    const rank = el('div', 'rl-rank')
    rank.append(el('span', '', deps.tr('Rang :', 'Rank:')))
    roles.forEach((r, i) => {
      if (i) rank.append(el('span', 'rl-rank-arrow', '›'))
      const b = el('b', '', roleDisplayName(r, lang))
      b.style.color = r.color
      rank.append(b)
    })
    rank.append(el('span', 'rl-rank-dot', '·'), el('span', 'rl-rank-note', deps.tr("un rôle n'agit que sur ceux placés après lui", 'a role only acts on those below it')))
    wrap.append(rank)

    const roleHead = (r: Role, cls: string): HTMLElement => {
      const head = el('div', cls)
      const nm = el('span', 'rl-mh-name')
      nm.style.color = r.color
      const dot = el('i', 'rl-dot')
      dot.style.background = r.color
      nm.append(dot, el('span', '', roleDisplayName(r, lang)))
      const tag = el('span', 'rl-mh-tag')
      if (r.badge) {
        const pill = el('span', 'rb-pill', r.badge)
        pill.style.color = r.color
        pill.style.background = hexToRgba(r.color, 0.16)
        pill.style.borderColor = hexToRgba(r.color, 0.34)
        tag.append(pill)
      } else if (r.icon === 'crown' || r.icon === 'shield') {
        tag.style.color = r.color
        tag.innerHTML = roleGlyphHtml(r.icon, 12)
      }
      const n = memberCountFor(r, members)
      head.append(nm, tag, el('span', 'rl-mh-n', n === 1 ? tr('1 membre', '1 member') : tr(`${n} membres`, `${n} members`)))
      return head
    }

    const scroll = el('div', 'rl-mgrid')
    const table = el('table', 'rl-mtable')
    const thead = el('thead')
    const hr = el('tr')
    hr.append(el('th', 'rl-mperm-h'))
    for (const r of roles) {
      const th = el('th', 'rl-mcol')
      th.dataset.role = r.id
      th.append(roleHead(r, 'rl-mhead'))
      hr.append(th)
    }
    thead.append(hr)
    const tbody = el('tbody')
    for (const grp of PERM_GROUPS) {
      const gr = el('tr', 'rl-mgrp')
      const gtd = el('td')
      gtd.append(el('span', '', tr(grp.labelFr, grp.labelEn)))
      gtd.colSpan = roles.length + 1
      gr.append(gtd)
      tbody.append(gr)
      for (const item of grp.items) {
        const row = el('tr')
        const label = el('td', 'rl-mperm')
        label.append(el('b', '', deps.tr(item.labelFr, item.labelEn)), el('small', '', deps.tr(item.descFr, item.descEn)))
        row.append(label)
        for (const r of roles) {
          const lock = lockAt(r, item.bit)
          const on = (shownPerms(r, draft) & item.bit) !== 0
          const td = el('td', 'rl-mcell')
          const b = el('button', `rl-cell${on ? ' on' : ''}${lock ? ' lock' : ''}${isChanged(r, draft, item.bit) ? ' changed' : ''}`) as HTMLButtonElement
          b.type = 'button'
          b.dataset.role = r.id
          b.dataset.bit = String(item.bit)
          b.disabled = Boolean(lock)
          b.setAttribute('aria-pressed', String(on))
          b.setAttribute('aria-label', `${roleDisplayName(r, lang)} · ${deps.tr(item.labelFr, item.labelEn)}`)
          if (lock) b.title = lockWord(lock)
          b.innerHTML = on ? icon('check') : lock ? icon('lock') : ''
          b.addEventListener('click', () => flip(r, item.bit))
          td.append(b)
          row.append(td)
        }
        tbody.append(row)
      }
    }
    table.append(thead, tbody)
    scroll.append(table)
    wrap.append(scroll)
  } else {
    // Default view: 1 role at a time with grouped switch cards (desktop + mobile)
    const single = el('div', 'rl-single')
    const lock = lockOf.get(picked.id) ?? ''
    if (lock) single.append(el('p', 'rl-lock-note', lockWord(lock)))

    for (const grp of PERM_GROUPS) {
      single.append(el('div', 'rl-grp-title', tr(grp.labelFr, grp.labelEn)))
      const card = el('div', 'rl-pcard')
      for (const item of grp.items) {
        const on = (shownPerms(picked, draft) & item.bit) !== 0
        const boxLock = lockAt(picked, item.bit)
        const changed = isChanged(picked, draft, item.bit)
        const row = el('label', `rl-prow${boxLock ? ' dis' : ''}${changed ? ' changed' : ''}`)
        const txt = el('div', 'rl-perm-txt')
        const head = el('div', 'rl-perm-head')
        head.append(el('b', '', tr(item.labelFr, item.labelEn)))
        if (changed) head.append(el('span', 'rl-mod-pill', deps.tr('Modifié', 'Modified')))
        txt.append(head, el('small', '', tr(item.descFr, item.descEn)))

        const ctrl = el('div', 'rl-prow-ctrl')
        if (boxLock) {
          const lockIco = el('i', 'rl-lock-ico')
          lockIco.innerHTML = icon('lock')
          ctrl.append(lockIco)
        }
        const sw = el('input', 'rl-switch') as HTMLInputElement
        sw.type = 'checkbox'
        sw.checked = on
        sw.disabled = Boolean(boxLock)
        sw.dataset.role = picked.id
        sw.dataset.bit = String(item.bit)
        sw.setAttribute('aria-label', `${roleDisplayName(picked, lang)} · ${deps.tr(item.labelFr, item.labelEn)}`)
        if (boxLock) row.title = lockWord(boxLock)
        sw.addEventListener('change', () => flip(picked, item.bit))
        ctrl.append(sw)
        row.append(txt, ctrl)
        card.append(row)
      }
      single.append(card)
    }
    wrap.append(single)
  }

  // Sticky save bar: N unsaved changes · Undo · Save
  const n = pendingCount(draft, roles)
  if (n > 0) {
    const bar = el('div', 'rl-savebar')
    bar.setAttribute('role', 'status')
    const draftRoles = [...draft.keys()].map((id) => roles.find((r) => r.id === id)).filter((r): r is Role => Boolean(r))
    const left = el('div', 'rl-save-left')
    const dot = el('i', 'rl-dot sm')
    dot.style.background = draftRoles.length === 1 ? draftRoles[0]!.color : '#8A7CFF'
    const summary = el('span', 'rl-save-n', deps.tr(`${n} modification${n > 1 ? 's' : ''} non enregistrée${n > 1 ? 's' : ''}`, `${n} unsaved change${n > 1 ? 's' : ''}`))
    left.append(dot, summary)
    if (draftRoles.length === 1) {
      const who = el('strong', 'rl-save-role', roleDisplayName(draftRoles[0]!, lang))
      who.style.color = draftRoles[0]!.color
      left.append(el('span', 'rl-save-sep', '·'), who)
    }
    const acts = el('div', 'rl-save-acts')
    const undo = textButton('b b-quiet b-sm rl-undo', deps.tr('Annuler', 'Undo'), () => { draft.clear(); a.redraw() })
    const save = textButton('b b-main b-sm rl-save', deps.tr('Enregistrer', 'Save'), () => { for (const msg of pendingUpdates(draft, roles)) deps.send(msg) })
    acts.append(undo, save)
    bar.append(left, acts)
    wrap.append(bar)
  }
  return wrap
}

/** The roles editor (`Paramètres du serveur › Rôles`): the roles on the left, the one picked on the right. */
export function createRolesPanel(deps: RolesUiDeps): RolesPanelController {
  const host = el('div', 'rl-panel')
  let selectedId: string | null = null
  let activeTab: 'perms' | 'look' | 'members' = 'perms'
  let roleQuery = ''
  let restoreRoleFilterFocus = false
  let memberQuery = ''
  let restoreSearchFocus = false
  let deleteArmedId: string | null = null
  let dragId: string | null = null
  let pendingSelectPrevIds: Set<string> | null = null
  const draft: PermDraft = new Map()
  let compare = false
  let mobileView: 'list' | 'detail' = 'list'
  let mobileReorder = false

  const render = (): void => {
    const roles = [...deps.roles()].sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))
    const members = deps.members().filter((m) => !m.left && !m.banned && !m.bot)
    const self = deps.me()
    const lang = deps.lang()
    const canRoles = Boolean(self && (self.admin || self.platformOwner || canIn(self, null, PERM.MANAGE_ROLES, roles)))
    pruneDraft(draft, roles)

    if (pendingSelectPrevIds) {
      const added = roles.find((r) => !pendingSelectPrevIds!.has(r.id))
      if (added) {
        selectedId = added.id
        mobileView = 'detail'
        pendingSelectPrevIds = null
      }
    }
    if (!selectedId || !roles.some((r) => r.id === selectedId)) {
      selectedId = roles.find((r) => r.id === SYSTEM_ROLE_IDS.MOD)?.id ?? roles[0]?.id ?? null
    }
    const selected = roles.find((r) => r.id === selectedId) ?? null
    const editable = Boolean(selected && canManageRole(self, selected, roles))

    host.classList.toggle('rl-wide', activeTab === 'perms' && compare)
    host.classList.toggle('is-mob-list', mobileView === 'list')
    host.classList.toggle('is-mob-detail', mobileView === 'detail')
    const body = el('div', 'rl-body')

    // ---- Left column: role list + filter + templates
    const aside = el('aside', `rl-aside${mobileReorder ? ' is-reordering' : ''}`)
    const newBtn = el('button', 'b b-main b-sm rl-new', `+ ${deps.tr('Nouveau rôle', 'New role')}`) as HTMLButtonElement
    newBtn.type = 'button'
    newBtn.disabled = !canRoles
    newBtn.addEventListener('click', () => {
      pendingSelectPrevIds = new Set(roles.map((r) => r.id))
      deps.send({
        t: 'role',
        op: 'create',
        name: deps.tr('Nouveau rôle', 'New role'),
        color: WOW_RARITY.uncommon.hex,
        hoist: false,
        perms: DEFAULT_MEMBER_PERMS,
        permsV2: true,
      })
      activeTab = 'look'
    })
    aside.append(newBtn)

    const filterIn = el('input', 'rl-rfilter') as HTMLInputElement
    filterIn.type = 'search'
    filterIn.value = roleQuery
    filterIn.placeholder = deps.tr('Filtrer les rôles…', 'Filter roles…')
    filterIn.addEventListener('input', () => { roleQuery = filterIn.value; restoreRoleFilterFocus = true; render() })
    aside.append(filterIn)
    if (restoreRoleFilterFocus) {
      restoreRoleFilterFocus = false
      queueMicrotask(() => { filterIn.focus(); filterIn.setSelectionRange(roleQuery.length, roleQuery.length) })
    }

    const asideHead = el('div', 'rl-aside-head')
    asideHead.append(el('span', 'rl-hint', deps.tr('Hiérarchie · Plus haut en haut', 'Hierarchy · Highest first')))
    if (canRoles) {
      const reorderBtn = textButton('rl-reorder-btn', mobileReorder ? deps.tr('Terminé', 'Done') : deps.tr('Réordonner', 'Reorder'), () => {
        mobileReorder = !mobileReorder
        render()
      })
      asideHead.append(reorderBtn)
    }
    aside.append(asideHead)

    const list = el('div', 'rl-list')
    const moveRole = (rid: string, dir: -1 | 1): void => {
      const middle = roles.filter((r) => r.id !== SYSTEM_ROLE_IDS.OWNER && !r.isDefault)
      const idx = middle.findIndex((r) => r.id === rid)
      const nextIdx = idx + dir
      if (idx < 0 || nextIdx < 0 || nextIdx >= middle.length) return
      const reordered = middle.slice()
      const [item] = reordered.splice(idx, 1)
      reordered.splice(nextIdx, 0, item!)
      deps.send({ t: 'role', op: 'reorder', ids: reordered.map((r) => r.id) })
    }

    const rq = roleQuery.trim().toLowerCase()
    const visibleRoles = rq ? roles.filter((r) => roleDisplayName(r, lang).toLowerCase().includes(rq) || (r.badge ?? '').toLowerCase().includes(rq)) : roles

    for (const r of visibleRoles) {
      const locked = r.id === SYSTEM_ROLE_IDS.OWNER || Boolean(r.isDefault) || !canManageRole(self, r, roles)
      const row = el('div', `rl-row${r.id === selected?.id ? ' on' : ''}${locked ? ' locked' : ''}`)
      row.dataset.role = r.id
      row.tabIndex = 0
      row.draggable = !locked && !rq
      if (!locked && !rq) {
        row.addEventListener('dragstart', () => { dragId = r.id; row.classList.add('dragging') })
        row.addEventListener('dragend', () => { dragId = null; row.classList.remove('dragging') })
        row.addEventListener('dragover', (ev) => { ev.preventDefault(); row.classList.add('over') })
        row.addEventListener('dragleave', () => { row.classList.remove('over') })
        row.addEventListener('drop', (ev) => {
          ev.preventDefault()
          row.classList.remove('over')
          if (!dragId || dragId === r.id) return
          const middle = roles.filter((x) => x.id !== SYSTEM_ROLE_IDS.OWNER && !x.isDefault).map((x) => x.id)
          const from = middle.indexOf(dragId)
          const to = middle.indexOf(r.id)
          if (from < 0 || to < 0) return
          middle.splice(from, 1)
          middle.splice(to, 0, dragId)
          deps.send({ t: 'role', op: 'reorder', ids: middle })
        })
      }
      const grip = el('span', 'rl-grip')
      grip.setAttribute('aria-hidden', 'true')
      if (!locked && !rq) {
        grip.innerHTML = '<svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor"><circle cx="2.5" cy="3" r="1.1"/><circle cx="7.5" cy="3" r="1.1"/><circle cx="2.5" cy="7" r="1.1"/><circle cx="7.5" cy="7" r="1.1"/><circle cx="2.5" cy="11" r="1.1"/><circle cx="7.5" cy="11" r="1.1"/></svg>'
      }
      const marker = el('span', 'rl-marker')
      if (r.icon === 'crown' || r.icon === 'shield') {
        marker.style.color = r.color
        marker.innerHTML = roleGlyphHtml(r.icon, 12)
      } else {
        const dot = el('i', 'rl-dot')
        dot.style.background = r.color
        marker.append(dot)
      }
      const name = el('span', 'rl-rname', roleDisplayName(r, lang))
      name.style.color = r.color
      row.append(grip, marker, name)
      if (r.badge) {
        const pill = el('span', 'rb-pill rl-row-badge', r.badge)
        pill.style.color = r.color
        pill.style.background = hexToRgba(r.color, 0.16)
        pill.style.borderColor = hexToRgba(r.color, 0.34)
        row.append(pill)
      }
      if (!locked && !rq) {
        const arrows = el('span', 'rl-arrows')
        const up = textButton('rl-arr', '↑', (e) => { e.stopPropagation(); moveRole(r.id, -1) })
        up.title = deps.tr('Monter', 'Move up')
        const dn = textButton('rl-arr', '↓', (e) => { e.stopPropagation(); moveRole(r.id, 1) })
        dn.title = deps.tr('Descendre', 'Move down')
        arrows.append(up, dn)
        row.append(arrows)
      }
      row.append(el('span', 'rl-rcnt', String(memberCountFor(r, members))), el('span', 'rl-rchev', '›'))
      row.addEventListener('click', () => {
        selectedId = r.id
        deleteArmedId = null
        mobileView = 'detail'
        render()
      })
      list.append(row)
    }
    aside.append(list)

    const tplBox = el('div', 'rl-tpl')
    tplBox.append(el('div', 'rl-tpl-title', deps.tr('Préréglages rapides', 'Quick templates')))
    const tplRow = el('div', 'rl-tpl-row')
    for (const tpl of ROLE_TEMPLATES) {
      const b = el('button', 'rl-tpl-btn', tr(tpl.nameFr, tpl.nameEn)) as HTMLButtonElement
      b.type = 'button'
      b.style.color = tpl.color
      b.disabled = !canRoles
      b.addEventListener('click', () => {
        const label = lang === 'fr' ? tpl.nameFr : tpl.nameEn // lang-ok: the name kept by the server, compared with those there
        const existing = roles.find((r) => r.name.toLowerCase() === label.toLowerCase())
        if (existing) { selectedId = existing.id; mobileView = 'detail'; render(); return }
        pendingSelectPrevIds = new Set(roles.map((r) => r.id))
        deps.send({
          t: 'role',
          op: 'create',
          name: label,
          color: tpl.color,
          badge: tpl.badge,
          hoist: tpl.hoist,
          perms: tpl.perms,
          permsV2: true,
        })
      })
      tplRow.append(b)
    }
    tplBox.append(tplRow)
    aside.append(tplBox)

    // ---- Right column: editor
    const main = el('div', 'rl-main')
    if (selected) {
      const top = el('div', 'rl-top')
      const titleWrap = el('div', 'rl-title-wrap')
      const backBtn = textButton('rl-back', `‹ ${deps.tr('Rôles', 'Roles')}`, () => {
        mobileView = 'list'
        compare = false
        render()
      })
      titleWrap.append(backBtn)
      const dot = el('i', 'rl-dot lg')
      dot.style.background = selected.color
      const h2 = el('h2', '', roleDisplayName(selected, lang))
      h2.style.color = selected.color
      titleWrap.append(dot, h2)
      if (selected.badge) {
        const badge = el('span', 'rb-pill', selected.badge)
        badge.style.color = selected.color
        badge.style.background = hexToRgba(selected.color, 0.16)
        badge.style.borderColor = hexToRgba(selected.color, 0.34)
        titleWrap.append(badge)
      }
      const rankIdx = roles.findIndex((r) => r.id === selected.id) + 1
      const below = roles.slice(rankIdx).map((r) => roleDisplayName(r, lang))
      const rankText = below.length && below.length <= 2
        ? `${deps.tr('Rang', 'Rank')} ${rankIdx} / ${roles.length} · ${below.join(' & ')}`
        : `${deps.tr('Rang', 'Rank')} ${rankIdx} / ${roles.length}`
      titleWrap.append(el('span', 'rl-rank-pill', rankText))

      const topActs = el('div', 'rl-top-acts')
      if (activeTab === 'perms') {
        const cmpBtn = textButton(`b b-sm ${compare ? 'b-main' : 'b-soft'} rl-mcompare`, compare ? deps.tr('Un rôle à la fois', 'One role at a time') : deps.tr('Comparer', 'Compare'), () => {
          compare = !compare
          render()
        })
        topActs.append(cmpBtn)
      }
      const isPreviewing = deps.previewRoleId() === selected.id
      const prevBtn = textButton(`b b-sm ${isPreviewing ? 'b-main' : 'b-soft'}`, isPreviewing ? deps.tr("Quitter l'aperçu", 'Exit preview') : deps.tr('Voir comme ce rôle', 'View as role'), () => {
        deps.setPreviewRoleId(isPreviewing ? null : selected.id)
        if (!isPreviewing) deps.close()
        else render()
      })
      topActs.append(prevBtn)
      top.append(titleWrap, topActs)
      main.append(top)

      // Tabs
      const tabs = el('div', 'rl-tabs')
      const mkTab = (id: 'perms' | 'look' | 'members', label: string): HTMLButtonElement => {
        const b = textButton(`rl-tab${activeTab === id ? ' on' : ''}`, label, () => { activeTab = id; render() })
        return b
      }
      const held = heldCount(shownPerms(selected, draft))
      tabs.append(
        mkTab('perms', `${deps.tr('Permissions', 'Permissions')} (${held} / ${TABLE_BITS.length})`),
        mkTab('look', deps.tr('Apparence', 'Appearance')),
        mkTab('members', `${deps.tr('Membres', 'Members')} · ${memberCountFor(selected, members)}`),
      )
      main.append(tabs)

      const content = el('div', 'rl-content')
      if (activeTab === 'perms') {
        content.append(buildPermsEditor({
          deps,
          roles,
          members,
          self,
          draft,
          compare,
          picked: selected,
          redraw: render,
        }))
      } else {
        if (!editable && selected.id === SYSTEM_ROLE_IDS.OWNER) {
          content.append(el('p', 'rl-lock-note', deps.tr('Le rôle Propriétaire détient toujours tous les droits et reste protégé.', 'The Owner role always holds all permissions and stays protected.')))
        } else if (!editable) {
          content.append(el('p', 'rl-lock-note', deps.tr('Ce rôle est égal ou supérieur au tien : lecture seule.', 'This role is equal to or above yours: read-only.')))
        }
        if (activeTab === 'look') {
        const fields = el('div', 'rl-fields')
        const nameWrap = el('label', 'rl-field')
        nameWrap.append(el('span', '', deps.tr('Nom du rôle', 'Role name')))
        const nameIn = el('input') as HTMLInputElement
        nameIn.value = selected.name
        nameIn.maxLength = ROLE_NAME_MAX
        nameIn.disabled = !editable
        nameWrap.append(nameIn)

        const badgeWrap = el('label', 'rl-field')
        badgeWrap.append(el('span', '', deps.tr('Badge court (optionnel)', 'Short badge (optional)')))
        const badgeIn = el('input') as HTMLInputElement
        badgeIn.value = selected.badge ?? ''
        badgeIn.maxLength = ROLE_BADGE_MAX
        badgeIn.placeholder = 'GUILDE'
        badgeIn.disabled = !editable || Boolean(selected.isDefault)
        badgeWrap.append(badgeIn)

        const saveLook = (): void => {
          if (!editable) return
          const nextName = cleanRoleName(nameIn.value)
          const nextBadge = cleanRoleBadge(badgeIn.value)
          if (!nextName) return
          if (nextName !== selected.name || nextBadge !== (selected.badge ?? '')) {
            deps.send({ t: 'role', op: 'update', id: selected.id, name: nextName, badge: nextBadge })
          }
        }
        nameIn.addEventListener('change', saveLook)
        badgeIn.addEventListener('change', saveLook)
        fields.append(nameWrap, badgeWrap)
        content.append(fields)

        if (!selected.isDefault) {
          const hoistRow = el('label', `rl-perm rl-hoist${!editable ? ' dis' : ''}`)
          const txt = el('div', 'rl-perm-txt')
          txt.append(el('b', '', deps.tr('Afficher séparément', 'Display separately')), el('small', '', deps.tr('Regroupe en haut des membres en ligne sous ce rôle.', 'Group online members separately under this role.')))
          const chk = el('input', 'rl-switch') as HTMLInputElement
          chk.type = 'checkbox'
          chk.checked = selected.hoist
          chk.disabled = !editable
          chk.addEventListener('change', () => {
            deps.send({ t: 'role', op: 'update', id: selected.id, hoist: chk.checked })
          })
          hoistRow.append(txt, chk)
          content.append(hoistRow)
        }

        const renderSwatches = (title: string, items: readonly { label: string; hex: string }[]): void => {
          content.append(el('div', 'rl-grp-title', title))
          const grid = el('div', 'rl-swatches')
          for (const sw of items) {
            const btn = el('button', `rl-sw${selected.color.toUpperCase() === sw.hex.toUpperCase() ? ' on' : ''}`) as HTMLButtonElement
            btn.type = 'button'
            btn.disabled = !editable
            const barEl = el('i', 'rl-sw-bar')
            barEl.style.background = sw.hex
            btn.append(barEl, el('span', '', sw.label), el('small', '', sw.hex))
            btn.addEventListener('click', () => {
              deps.send({ t: 'role', op: 'update', id: selected.id, color: sw.hex })
            })
            grid.append(btn)
          }
          content.append(grid)
        }
        renderSwatches(deps.tr('Palette rareté (calibrée fond noir)', 'Rarity palette (dark-mode safe)'), BASE_RARITY_SWATCHES)
        renderSwatches(deps.tr('Teintes personnalisées', 'Custom tints'), CUSTOM_ROLE_SWATCHES)

        // Live preview line
        const prev = el('div', 'rl-preview')
        const prevHead = el('div', 'rl-preview-head')
        const prevName = el('b', '', self?.name ?? 'Alex')
        prevName.style.color = selected.color
        prevHead.append(prevName)
        const disp = memberDisplayRole({ id: 'preview', admin: selected.id === SYSTEM_ROLE_IDS.OWNER, player: true, roleIds: selected.isDefault ? [] : [selected.id] }, roles)
        const badge = roleBadgeEl(disp)
        if (badge) prevHead.append(badge)
        prevHead.append(el('time', '', '11:04'))
        prev.append(prevHead, el('p', '', deps.tr('Aperçu en direct dans le chat et la liste des membres.', 'Live preview in chat and the member list.')))
        content.append(prev)

        if (!selected.isSystem && editable) {
          const armed = deleteArmedId === selected.id
          const del = textButton('b b-danger b-sm rl-del', armed ? deps.tr('Confirmer la suppression', 'Confirm delete') : deps.tr('Supprimer ce rôle', 'Delete role'), () => {
            if (armed) {
              deleteArmedId = null
              deps.send({ t: 'role', op: 'delete', id: selected.id })
            } else {
              deleteArmedId = selected.id
              render()
            }
          })
          content.append(del)
        }
      } else {
        if (selected.isDefault) {
          content.append(el('p', 'rl-lock-note', deps.tr('Attribué automatiquement à tous les membres connectés.', 'Automatically granted to every signed-in member.')))
        } else {
          const hasRole = (m: Member): boolean => selected.id === SYSTEM_ROLE_IDS.OWNER
            ? Boolean(m.admin || m.roleIds?.includes('owner'))
            : Boolean(m.roleIds?.includes(selected.id) || (selected.id === SYSTEM_ROLE_IDS.MOD && m.mod && !m.roleIds?.length))

          if (editable) {
            const search = el('input', 'rl-search') as HTMLInputElement
            search.type = 'search'
            search.value = memberQuery
            search.placeholder = deps.tr('Rechercher un membre…', 'Search members…')
            search.addEventListener('input', () => { memberQuery = search.value; restoreSearchFocus = true; render() })
            content.append(search)
            if (restoreSearchFocus) {
              restoreSearchFocus = false
              queueMicrotask(() => { search.focus(); search.setSelectionRange(memberQuery.length, memberQuery.length) })
            }
          }

          const q = editable ? memberQuery.trim().toLowerCase() : ''
          const filtered = members
            .filter((m) => (editable
              ? (!q
                || m.name.toLowerCase().includes(q)
                || Boolean(m.handle?.toLowerCase().includes(q))
                || Boolean(m.accountHandle?.toLowerCase().includes(q)))
              : hasRole(m)))
            .sort((a, b) => Number(hasRole(b)) - Number(hasRole(a))
              || Number(b.player !== false) - Number(a.player !== false)
              || a.name.localeCompare(b.name, lang))
          const mlist = el('div', 'rl-mlist')
          for (const m of filtered) {
            const has = hasRole(m)
            const isGuest = m.player === false
            const canToggle = editable && canAssignRoleTo(self, m, selected, roles)
            const row = el('label', `rl-mrow${!canToggle ? ' dis' : ''}`)
            const left = el('div', 'rl-mleft')
            left.append(deps.makeAvatar(m), el('span', 'rl-mname', m.name))
            if (isGuest) {
              left.append(el('span', 'rl-mguest', deps.tr('Invité', 'Guest')))
            } else {
              const handle = m.accountHandle || m.handle
              if (handle) left.append(el('span', 'rl-mhandle', `@${handle}`))
            }
            if (editable) {
              const chk = el('input', 'rl-switch') as HTMLInputElement
              chk.type = 'checkbox'
              chk.checked = has
              chk.disabled = !canToggle
              if (!canToggle) {
                chk.title = isGuest && !has
                  ? deps.tr('Compte requis', 'Account required')
                  : deps.tr('Verrouillé pour toi', 'Locked for you')
              }
              chk.addEventListener('change', () => {
                chk.checked = has
                if (!canToggle) return
                deps.send({ t: 'role', op: 'assign', member: m.id, roleIds: toggledRoleIds(m, selected.id) })
              })
              row.append(left, chk)
            } else {
              row.append(left)
            }
            mlist.append(row)
          }
          if (!filtered.length) {
            mlist.append(el('p', 'rl-lock-note', editable
              ? deps.tr('Aucun membre trouvé.', 'No matching members.')
              : deps.tr("Personne n'a ce rôle.", 'Nobody has this role.')))
          }
          content.append(mlist)
        }
        }
      }
      main.append(content)
    }

    body.append(aside, main)
    host.replaceChildren(body)
  }

  return {
    host,
    panel() { render(); return host },
    focus({ role, member }) {
      if (role) { selectedId = role; activeTab = 'perms'; mobileView = 'detail' }
      if (member !== undefined) {
        const roles = deps.roles()
        const assignable = roles.filter((r) => !r.isDefault && canManageRole(deps.me(), r, roles))
        if (!assignable.some((r) => r.id === selectedId)) selectedId = assignable[0]?.id ?? selectedId
        activeTab = 'members'
        memberQuery = member
        mobileView = 'detail'
      }
    },
    reset() {
      draft.clear()
      compare = false
      mobileView = 'list'
      mobileReorder = false
      roleQuery = ''
      deleteArmedId = null
      pendingSelectPrevIds = null
      memberQuery = ''
      activeTab = 'perms'
    },
    sync() {
      if (host.isConnected) render()
      syncRolesSubmenu()
    },
    clearPendingCreate() { pendingSelectPrevIds = null },
    isOpen: () => host.isConnected,
  }
}

export interface ChannelAccessDeps {
  room: Channel
  lang: RoleLang
  tr: (fr: string, en: string) => string
  roles: readonly Role[]
  me: Member | undefined
  /** Opens the server's roles, where one is made: absent for whoever may not manage them. */
  manageRoles?: () => void
  send: (msg: ClientMessage) => void
}

/**
 * Visibility and permissions by role.
 */
export function buildChannelAccessSection(deps: ChannelAccessDeps): HTMLElement {
  const { room, roles, tr, lang } = deps
  const wrap = el('div', 'ac')
  const who = accessWho(room)
  // R1, the server's own rule (`mayChangeAccess`): what is greyed here is what it refuses.
  const setsWho = mayChangeAccess(deps.me, room, roles, { kind: 'who' })

  wrap.append(el('div', 'rl-grp-title', tr('Qui entre ici', 'Who comes in')))
  const seg = el('div', 'ac-who')
  const choices: { id: AccessWho; ico: string; fr: string; en: string; disabled: boolean }[] = [
    { id: 'all', ico: 'users', fr: 'Tout le serveur', en: 'The whole server', disabled: !setsWho || !!room.encrypted },
    { id: 'roles', ico: 'shield', fr: 'Rôles choisis', en: 'Chosen roles', disabled: !setsWho },
  ]
  for (const c of choices) {
    const b = el('button', `ac-who-b${who === c.id ? ' on' : ''}`) as HTMLButtonElement
    b.type = 'button'
    b.disabled = c.disabled
    b.innerHTML = `${icon(c.ico)}<span></span>`
    b.lastElementChild!.textContent = tr(c.fr, c.en)
    b.addEventListener('click', () => {
      if (who !== c.id) {
        for (const sib of seg.querySelectorAll<HTMLButtonElement>('.ac-who-b')) sib.classList.toggle('on', sib === b)
        hint.textContent = modeHint(c.id)
        deps.send({ t: 'role', op: 'access', channel: room.id, who: c.id })
      }
    })
    seg.append(b)
  }
  const modeHint = (mode: AccessWho): string => mode !== 'all'
    ? tr('Privé : seuls les rôles cochés dans Voir (et le staff) voient ce salon.', 'Private: only roles checked under See (and staff) can see this channel.')
    : tr('Ouvert à tout le serveur, sauf les rôles décochés dans Voir.', 'Open to the whole server, except roles unchecked under See.')
  const hint = el('small', 'rl-muted ac-who-hint', modeHint(who))
  wrap.append(seg, hint)

  const head = el('div', 'ac-head')
  head.append(el('div', 'rl-grp-title', tr('Qui peut', 'Who may')))
  if (deps.manageRoles) {
    const link = textButton('b b-quiet b-sm ac-roles', tr('Gérer les rôles', 'Manage roles'), () => deps.manageRoles?.())
    head.append(link)
  }
  wrap.append(head)

  const voice = room.kind === 'voice'
  const cols: { bit: number; fr: string; en: string }[] = [
    { bit: PERM.VIEW_CHANNEL, fr: 'Voir', en: 'See' },
    { bit: PERM.SEND_MESSAGES, fr: 'Écrire', en: 'Write' },
    ...(voice ? [{ bit: PERM.CONNECT_SPEAK, fr: 'Parler', en: 'Speak' }, { bit: PERM.STREAM_VIDEO, fr: 'Partager l’écran', en: 'Share screen' }] : []),
  ]
  const grid = el('div', `ac-grid${voice ? '' : ' text'}`)
  grid.append(el('span', ''))
  for (const c of cols) grid.append(el('span', 'ac-col', tr(c.fr, c.en)))
  const lines: { id: string; name: string; color: string; badge: string }[] = [...roles]
    .filter((r) => r.id !== SYSTEM_ROLE_IDS.OWNER)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: roleDisplayName(r, lang), color: r.color, badge: r.badge ?? '' }))
  for (const line of lines) {
    const name = el('span', 'ac-role')
    const dot = el('i', 'rl-dot sm')
    dot.style.background = line.color
    name.append(dot, el('b', '', line.name))
    if (line.badge) {
      const badge = el('small', 'ac-badge', line.badge)
      badge.style.color = line.color
      badge.style.background = hexToRgba(line.color, 0.16)
      name.append(badge)
    }
    grid.append(name)
    for (const c of cols) {
      const on = accessCell(room, roles, line.id, c.bit)
      const b = el('button', `ac-box${on ? ' on' : ''}`) as HTMLButtonElement
      b.type = 'button'
      b.disabled = !mayChangeAccess(deps.me, room, roles, { kind: 'bits', target: { role: line.id }, bits: c.bit })
      b.setAttribute('aria-pressed', String(on))
      b.setAttribute('aria-label', `${line.name} · ${tr(c.fr, c.en)}`)
      b.innerHTML = icon(on ? 'check' : 'x')
      let curOn = on
      b.addEventListener('click', () => {
        curOn = !curOn
        b.classList.toggle('on', curOn)
        b.setAttribute('aria-pressed', String(curOn))
        b.innerHTML = icon(curOn ? 'check' : 'x')
        deps.send({ t: 'role', op: 'cell', channel: room.id, targetId: line.id, perm: c.bit, on: curOn })
      })
      grid.append(b)
    }
  }
  wrap.append(grid)
  return wrap
}

/** Compact summary badge for the `Roles ›` menu item from an explicit role-id list. */
export function memberRolesSummaryForIds(roleIds: readonly string[], roles: readonly Role[], lang: RoleLang): string | undefined {
  const held = roles
    .filter((r) => !r.isDefault && r.id !== SYSTEM_ROLE_IDS.OWNER && roleIds.includes(r.id))
    .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))
  if (!held.length) return undefined
  const top = roleDisplayName(held[0]!, lang)
  return held.length === 1 ? top : `${top} +${held.length - 1}`
}

/** Compact summary badge for the `Roles ›` menu item (highest assigned non-owner role, plus `+N` if multiple). */
export function memberRolesSummary(member: Member, roles: readonly Role[], lang: RoleLang): string | undefined {
  const baseIds = member.roleIds && member.roleIds.length > 0 ? member.roleIds : (member.mod ? [SYSTEM_ROLE_IDS.MOD] : [])
  return memberRolesSummaryForIds(baseIds, roles, lang)
}

let activeRolesSubmenuSync: ((forceReset?: boolean) => void) | null = null

/** Re-renders an open right-click `Roles ›` submenu when server member/role updates arrive. */
export function syncRolesSubmenu(): void {
  activeRolesSubmenuSync?.(false)
}

/** Clears optimistic pending toggles in an open `Roles ›` submenu after a server refusal. */
export function resetRolesSubmenuPending(): void {
  activeRolesSubmenuSync?.(true)
}

export interface RolesSubmenuDeps {
  getActor: () => Member | undefined
  getTarget: () => Member | undefined
  getRoles: () => readonly Role[]
  lang: RoleLang
  tr: (fr: string, en: string) => string
  send: (msg: ClientMessage) => void
  onSummaryChange?: (summary: string | undefined) => void
  onManageRoles?: () => void
}

/**
 * Full-width toggle list inside the member `Roles ›` submenu.
 * Stays open on click so switches compose rapid multi-role toggles cleanly and sync with server confirmations.
 */
export function buildRolesSubmenu(deps: RolesSubmenuDeps): HTMLElement {
  const PENDING_TTL_MS = 5000
  const wrap = el('div', 'rl-sub-list')
  let pendingIds: string[] | null = null
  let pendingInFlight = 0
  let pendingAt = 0
  let pendingTimer: number | null = null
  let lastSig = ''
  let lastTargetRoleSig = ''

  const clearPendingTimer = (): void => {
    if (pendingTimer !== null) {
      window.clearTimeout(pendingTimer)
      pendingTimer = null
    }
  }

  const clearPending = (): void => {
    clearPendingTimer()
    pendingInFlight = 0
    pendingIds = null
    pendingAt = 0
  }

  const activePending = (): string[] | null => {
    if (pendingIds && Date.now() - pendingAt >= PENDING_TTL_MS) {
      clearPending()
    }
    return pendingIds
  }

  const serverBaseOf = (target: Member): string[] =>
    target.roleIds && target.roleIds.length > 0 ? [...target.roleIds] : (target.mod ? [SYSTEM_ROLE_IDS.MOD] : [])

  const targetRoleSigOf = (target: Member | undefined): string =>
    JSON.stringify([target?.id ?? '', target?.mod ?? false, [...(target?.roleIds ?? [])].sort()])

  const computeSig = (actor: Member | undefined, target: Member | undefined, roles: readonly Role[]): string =>
    JSON.stringify([
      actor?.id ?? '',
      actor?.admin ?? false,
      actor?.platformOwner ?? false,
      actor?.roleIds ?? [],
      target?.id ?? '',
      target?.mod ?? false,
      target?.left ?? false,
      target?.banned ?? false,
      target?.roleIds ?? [],
      roles.map((r) => [r.id, r.name, r.color, r.badge ?? '', r.position, r.perms]),
    ])

  const render = (): void => {
    const actor = deps.getActor()
    const target = deps.getTarget()
    const roles = deps.getRoles()
    lastSig = computeSig(actor, target, roles)
    lastTargetRoleSig = targetRoleSigOf(target)
    const manageable = actor && target
      ? [...roles]
        .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))
        .filter((r) => canAssignRoleTo(actor, target, r, roles))
      : []
    wrap.replaceChildren()
    if (!target || !manageable.length) {
      deps.onSummaryChange?.(undefined)
      wrap.append(el('p', 'rl-sub-empty', deps.tr('Aucun rôle modifiable.', 'No assignable roles.')))
      return
    }
    const baseIds = activePending() ?? serverBaseOf(target)
    deps.onSummaryChange?.(memberRolesSummaryForIds(baseIds, roles, deps.lang))
    const cur = new Set(baseIds)
    for (const r of manageable) {
      const rid = r.id
      const on = cur.has(rid)
      const row = el('label', `rl-sub-row${on ? ' on' : ''}`)
      if (on) row.style.background = hexToRgba(r.color, 0.1)
      const left = el('span', 'rl-sub-left')
      const dot = el('i', 'rl-dot sm')
      dot.style.background = r.color
      left.append(dot, el('span', 'rl-sub-name', roleDisplayName(r, deps.lang)))
      if (r.badge) {
        const badge = el('small', 'rl-sub-badge', r.badge)
        badge.style.color = r.color
        badge.style.background = hexToRgba(r.color, 0.16)
        left.append(badge)
      }
      const chk = el('input', 'rl-switch') as HTMLInputElement
      chk.type = 'checkbox'
      chk.checked = on
      chk.setAttribute('aria-label', `${target.name} · ${roleDisplayName(r, deps.lang)}`)
      chk.addEventListener('click', (ev) => ev.stopPropagation())
      chk.addEventListener('change', (ev) => {
        ev.stopPropagation()
        const liveActor = deps.getActor()
        const liveTarget = deps.getTarget()
        const liveRoles = deps.getRoles()
        const liveRole = liveRoles.find((x) => x.id === rid)
        if (!liveActor || !liveTarget || !liveRole || !canAssignRoleTo(liveActor, liveTarget, liveRole, liveRoles)) {
          chk.checked = on
          return
        }
        const nextSet = new Set(activePending() ?? serverBaseOf(liveTarget))
        if (nextSet.has(rid)) nextSet.delete(rid)
        else nextSet.add(rid)
        const next = [...nextSet]
        pendingIds = next
        pendingInFlight += 1
        pendingAt = Date.now()
        clearPendingTimer()
        pendingTimer = window.setTimeout(() => {
          pendingTimer = null
          if (!wrap.isConnected) {
            clearPending()
            return
          }
          if (pendingIds && Date.now() - pendingAt >= PENDING_TTL_MS) {
            clearPending()
            render()
          }
        }, PENDING_TTL_MS)
        deps.send({ t: 'role', op: 'assign', member: liveTarget.id, roleIds: next })
        render()
      })
      row.addEventListener('click', (ev) => ev.stopPropagation())
      row.append(left, chk)
      wrap.append(row)
    }
    if (deps.onManageRoles) {
      const sep = el('div', 'menu-sep')
      const manage = el('button', 'b b-row b-sm menu-item') as HTMLButtonElement
      manage.type = 'button'
      const ico = el('i', 'mi-ico')
      ico.setAttribute('aria-hidden', 'true')
      ico.innerHTML = icon('settings')
      const txt = el('span', 'mi-text')
      txt.append(el('span', 'mi-lbl', deps.tr('Gérer les rôles…', 'Manage roles…')))
      manage.append(ico, txt)
      manage.addEventListener('click', (ev) => {
        ev.stopPropagation()
        deps.onManageRoles?.()
      })
      wrap.append(sep, manage)
    }
  }
  const sync = (forceReset = false): void => {
    if (!wrap.isConnected) {
      clearPending()
      if (activeRolesSubmenuSync === sync) activeRolesSubmenuSync = null
      return
    }
    if (forceReset) {
      clearPending()
      render()
      return
    }
    const actor = deps.getActor()
    const target = deps.getTarget()
    const roles = deps.getRoles()
    const nextSig = computeSig(actor, target, roles)
    if (nextSig === lastSig) return
    const nextRoleSig = targetRoleSigOf(target)
    if (pendingInFlight > 0 && nextRoleSig !== lastTargetRoleSig) {
      const wantSorted = [...(pendingIds ?? [])].sort()
      const srvSorted = target ? serverBaseOf(target).sort() : []
      if (JSON.stringify(wantSorted) === JSON.stringify(srvSorted)) {
        clearPending()
      } else {
        pendingInFlight -= 1
        if (pendingInFlight === 0) clearPending()
      }
    }
    render()
  }
  activeRolesSubmenuSync = sync
  render()
  return wrap
}
