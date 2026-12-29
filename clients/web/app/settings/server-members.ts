/** Settings: a server's « Membres » tab: everyone there, and on a line one's name here, their roles, and the server itself. */
import { MOOD_MAX, cleanMood } from '../../../../shared/home'
import { NAME_MAX, type Member } from '../../../../shared/protocol'
import { canAssignRoleTo, canEditOtherMemberMood, canRenameOtherMember } from '../../../../shared/roles'
import { icon } from '../../icons'
import { memberRolesSummary } from '../../roles-ui'
import { lang, t } from '../../words'
import { act, make, net } from '../core'
import '../shell'
import { face, me, online, placeCaps, resolveAvatarUrl, rolesModal, tr } from '../index'

/** More lines than this at once say nothing: the search finds the others. */
const SHOWN = 80

const panel = make('div', 'sbox sm-members')
const count = make('span', 'dev-count')
const search = make('input', 'asm-input sm-search')
const list = make('div', 'sm-list')
/** The line opened, and what is typed there: kept while the list is drawn again around it. */
let opened: { id: string; form: HTMLElement; sig: string } | null = null
let drawn = ''

search.type = 'search'
search.autocomplete = 'off'
search.addEventListener('input', () => draw(true))
{
  const head = make('div', 'dev-head')
  const left = make('div', 'dev-head-left')
  left.append(make('h4', '', ''), count)
  head.append(left)
  panel.append(head, search, list)
}

const here = (): Member[] => [...net.members.values()].filter((m) => !m.left && !m.banned)
const rank = (m: Member): number => m.admin ? Infinity : Math.max(0, ...(m.roleIds ?? []).map((id) => net.roles.find((r) => r.id === id)?.position ?? 0))

/** Whether the server can be handed to this person: the owner alone may, to someone with an account who is still there. */
export const canTakeServer = (m: Member): boolean =>
  placeCaps().transferServer && m.id !== net.me && !m.admin && !m.bot && !m.left && !m.banned && Boolean(m.player)

interface Rights { rename: boolean; mood: boolean; clearMood: boolean; roles: boolean; transfer: boolean }
function rightsOn(m: Member): Rights {
  const caps = placeCaps()
  const self = me()
  return {
    rename: canRenameOtherMember(self, m, caps, net.roles),
    mood: canEditOtherMemberMood(self, m, caps, net.roles, true),
    clearMood: canEditOtherMemberMood(self, m, caps, net.roles, false) && Boolean(cleanMood(m.mood ?? '')),
    roles: !m.bot && caps.manageRoles && net.roles.some((r) => canAssignRoleTo(self, m, r, net.roles)),
    transfer: canTakeServer(m),
  }
}

function field(label: string, value: string, max: number, placeholder = ''): { row: HTMLElement; input: HTMLInputElement } {
  const row = make('label', 'ssm-field')
  const input = make('input', 'asm-input')
  input.type = 'text'
  input.value = value
  input.maxLength = max
  input.placeholder = placeholder
  input.autocomplete = 'off'
  row.append(make('span', 'asm-lbl', label), input)
  return { row, input }
}

function editor(m: Member, can: Rights): HTMLElement {
  const box = make('div', 'sm-edit')
  const name = can.rename ? field(tr('Pseudo sur le serveur', 'Name on this server'), m.name, NAME_MAX) : null
  const mood = can.mood ? field(t.editMemberMood, m.mood ?? '', MOOD_MAX, t.editMemberMoodPlaceholder) : null
  const save = (): void => {
    const nextName = name?.input.value.trim()
    if (nextName && nextName !== m.name) net.send({ t: 'rename', member: m.id, name: nextName })
    if (mood) {
      const next = cleanMood(mood.input.value)
      if (next !== cleanMood(m.mood ?? '')) net.send({ t: 'set_mood', member: m.id, mood: next })
    }
    opened = null
    draw(true)
  }
  for (const f of [name, mood]) {
    if (!f) continue
    f.input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save() } })
    box.append(f.row)
  }
  const acts = make('div', 'sm-acts')
  if (name || mood) acts.append(act(t.menuSave, true, save))
  if (!mood && can.clearMood) acts.append(act(tr('Effacer la phrase', 'Clear phrase'), false, () => net.send({ t: 'set_mood', member: m.id, mood: '' })))
  if (can.roles) acts.append(act(tr('Rôles', 'Roles'), false, () => rolesModal.open({ member: m.name })))
  if (can.transfer) {
    const give = act(tr('Transférer la propriété', 'Transfer ownership'), false, () => {
      if (note.hidden) { note.hidden = false; give.textContent = tr('Confirmer le transfert', 'Confirm transfer'); give.classList.add('sure'); return }
      net.send({ t: 'moderate', op: 'transfer', member: m.id })
      opened = null
      draw(true)
    })
    give.classList.add('sm-give')
    const server = net.info?.name || tr('ce serveur', 'this server')
    const note = make('p', 'ssm-ro-note', tr(
      `${m.name} deviendra propriétaire de ${server}. Tu passeras Admin et seul ${m.name} pourra te rendre la propriété.`,
      `${m.name} will become the owner of ${server}. You will become Admin and only ${m.name} can transfer ownership back.`,
    ))
    note.hidden = true
    acts.append(give)
    box.append(acts, note)
  } else box.append(acts)
  return box
}

function draw(force = false): void {
  const people = here()
  const q = search.value.trim().toLowerCase()
  const sig = JSON.stringify([lang, q, opened?.id, placeCaps(), net.roles.map((r) => [r.id, r.name, r.position, r.perms]),
    people.map((m) => [m.id, m.name, m.mood, m.avatar, m.admin, m.roleIds, m.mod])])
  if (!force && sig === drawn) return
  drawn = sig
  panel.querySelector('h4')!.textContent = tr('Membres du serveur', 'Server members')
  search.placeholder = tr('Rechercher un membre…', 'Search members…')
  search.setAttribute('aria-label', search.placeholder)
  count.textContent = String(people.length)
  const found = people
    .filter((m) => !q || m.name.toLowerCase().includes(q) || Boolean(m.handle?.toLowerCase().includes(q)))
    .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name, lang))
  // Whoever is opened stays drawn, wherever the sort and the limit would put them.
  const shown = found.slice(0, SHOWN)
  const kept = opened && !q ? found.find((m) => m.id === opened!.id) : undefined
  if (kept && !shown.includes(kept)) shown.unshift(kept)

  const typing = opened?.form.contains(document.activeElement) ? document.activeElement as HTMLInputElement : null
  const cursor: [number | null, number | null] | null = typing instanceof HTMLInputElement ? [typing.selectionStart, typing.selectionEnd] : null
  const rows: HTMLElement[] = shown.map((m) => {
    const can = rightsOn(m)
    const any = Object.values(can).some(Boolean)
    const row = make('div', 'sm-row')
    row.dataset.member = m.id
    const line = make('button', 'sm-line')
    line.type = 'button'
    line.disabled = !any
    line.append(face(m.name, resolveAvatarUrl(m.avatar, 'server'), 'round'), make('b', '', m.name))
    const badge = m.admin ? tr('Propriétaire', 'Owner') : memberRolesSummary(m, net.roles, lang === 'fr' ? 'fr' : 'en')
    if (badge) line.append(make('small', 'sm-badge', badge))
    if (any) {
      const isOpen = opened?.id === m.id
      line.setAttribute('aria-expanded', String(isOpen))
      const chev = make('i', 'sm-chev')
      chev.innerHTML = icon(isOpen ? 'chevron-up' : 'chevron-down')
      line.append(chev)
      line.addEventListener('click', () => { if (isOpen) { opened = null; draw(true) } else openMember(m.id) })
    }
    row.append(line)
    if (opened?.id === m.id && any) {
      // Made again only when something about them, or one's rights on them, changed; never under what is being typed.
      const now = typing ? opened.sig : JSON.stringify([m.name, m.mood, can, lang])
      if (opened.sig !== now) { opened.form = editor(m, can); opened.sig = now }
      row.append(opened.form)
    }
    return row
  })
  if (!rows.length) rows.push(make('p', 'ssm-hint', tr('Aucun membre trouvé.', 'No matching members.')))
  else if (found.length > shown.length) rows.push(make('p', 'ssm-hint', tr('Cherche un pseudo pour voir les autres membres.', 'Search for a name to see the other members.')))
  list.replaceChildren(...rows)
  if (typing?.isConnected) {
    typing.focus()
    if (cursor) typing.setSelectionRange(cursor[0], cursor[1])
  }
}

function openMember(id: string): void {
  opened = { id, form: make('div'), sig: '' }
  draw(true)
  opened?.form.querySelector<HTMLInputElement>('input')?.focus()
}

export const serverMembers = {
  panel(): HTMLElement { draw(); return panel },
  sync(): void { if (panel.isConnected && online()) draw() },
  reset(): void { opened = null; search.value = ''; drawn = '' },
}
