/** « New room »: one window for a text room, a voice room or a category, and for a category's new name. */
import { NAME_MAX, TOPIC_MAX, cleanTopic } from '../../../../shared/protocol'
import { icon } from '../../icons'
import { iconTextButton, textButton } from '../../buttons'
import { t, lang } from '../../words'
import { kept, make, net, norm } from '../core'
import '../shell'
import { smallWindow } from '../shell/small-window'
import { askRoom, isSelfGuest, myName, online, paint, placeCaps, roomPeopleState, rooms, showNoticeToast, tr } from '../index'
import type { RoomKind } from './room-draft'

const CATEGORY_MAX = 32

function defaultRoomName(): string {
  const baseName = t.defaultRoom(myName() || kept.get('rooftop.name'))
  const existing = new Set(rooms().map((r) => norm(r.name)))
  if (!existing.has(norm(baseName))) return baseName
  for (let i = 2; i < 50; i += 1) {
    const candidate = `${baseName} ${i}`
    if (!existing.has(norm(candidate))) return candidate
  }
  return baseName
}

function field(label: string, className: string, max: number): { box: HTMLElement; input: HTMLInputElement } {
  const box = make('label', 'small-field')
  const input = make('input', className) as HTMLInputElement
  input.type = 'text'
  input.maxLength = max
  input.spellcheck = false
  input.autocomplete = 'off'
  box.append(make('small', '', label), input)
  return { box, input }
}

function switchRow(glyph: string, name: string, sub: string, className: string, onChange: (on: boolean) => void): { row: HTMLElement; input: HTMLInputElement } {
  const row = make('label', `small-switch ${className}`)
  const ico = make('i')
  ico.innerHTML = icon(glyph)
  const words = make('span', 'small-switch-words')
  words.append(make('b', '', name), ...(sub ? [make('small', '', sub)] : []))
  const input = make('input') as HTMLInputElement
  input.type = 'checkbox'
  input.setAttribute('role', 'switch')
  input.addEventListener('change', () => onChange(input.checked))
  row.append(ico, words, input)
  return { row, input }
}

export interface RoomWindow {
  kind?: RoomKind
  /** The category whose « + » was pressed: shown chosen, another can be. */
  categoryId?: string | null
  /** A category to rename: the same window, with its name. */
  rename?: { id: string; name: string }
}

export function openRoomWindow({ kind = 'voice', categoryId = null, rename }: RoomWindow = {}): void {
  if (!online() || isSelfGuest() || !placeCaps().manageChannels) return
  // The server it was opened on: nothing is made on another one the screen moved to meanwhile.
  const base = net.base
  if (rename) kind = 'category'
  let closed = false
  let encrypted = false
  const made = smallWindow('room-new', '')
  const form = make('form', 'openroom')
  form.noValidate = true

  const kinds = make('div', 'seg openroom-kind')
  kinds.setAttribute('role', 'group')
  kinds.setAttribute('aria-label', tr('Type', 'Type'))
  const kindButton = (id: RoomKind, glyph: string, label: string): HTMLButtonElement => {
    const button = iconTextButton('b b-tab b-sm', glyph, label, () => { kind = id; sync(); name.input.focus() })
    button.dataset.kind = id
    return button
  }
  kinds.append(kindButton('text', 'hash', tr('Texte', 'Text')), kindButton('voice', 'volume-2', tr('Vocal', 'Voice')), kindButton('category', 'folder-open', tr('Catégorie', 'Category')))

  const name = field(tr('Nom', 'Name'), 'openroom-name', NAME_MAX)
  const topic = field(tr('Sujet (optionnel)', 'Topic (optional)'), 'openroom-topic', TOPIC_MAX)
  const fallback = defaultRoomName()
  if (rename) name.input.value = rename.name

  const categories = [...net.categories].sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name, lang))
  if (!categories.some((one) => one.id === categoryId)) categoryId = null
  const where = make('div', 'openroom-where')
  where.append(make('h4', '', tr('Catégorie', 'Category')))
  const chips = make('div', 'openroom-chips')
  chips.setAttribute('role', 'group')
  chips.setAttribute('aria-label', tr('Catégorie', 'Category'))
  for (const one of [{ id: null, name: tr('Aucune', 'None') }, ...categories]) {
    const chip = textButton('openroom-chip', one.name, () => { categoryId = one.id; sync() })
    chip.dataset.category = one.id ?? ''
    chips.append(chip)
  }
  where.append(chips)

  const closedRow = switchRow('lock', tr('Salon privé', 'Private room'), tr('Seules les personnes invitées entrent', 'Only invited people can enter'), 'openroom-closed', (on) => { closed = on })
  const e2eeRow = switchRow('shield', tr('Chiffrement', 'Encryption'), tr('Chiffrement de bout en bout', 'End-to-end encryption'), 'openroom-e2ee', (on) => { encrypted = on; sync() })
  const about = make('p', 'openroom-about', tr("Elle range les salons sous un même titre. Pour la renommer, la même fenêtre s'ouvre avec son nom.", 'It groups rooms under one title. To rename it, this same window opens with its name.'))

  const foot = make('div', 'small-foot')
  const go = make('button', 'b b-main') as HTMLButtonElement
  go.type = 'submit'
  foot.append(textButton('b b-soft', t.cancel, made.close), go)

  const sync = (): void => {
    const category = kind === 'category'
    made.title(rename ? tr('Renommer la catégorie', 'Rename category') : category ? tr('Nouvelle catégorie', 'New category') : t.addRoom)
    for (const button of kinds.querySelectorAll<HTMLButtonElement>('button')) {
      const on = button.dataset.kind === kind
      button.classList.toggle('on', on)
      button.setAttribute('aria-pressed', String(on))
    }
    for (const chip of chips.querySelectorAll<HTMLButtonElement>('button')) {
      const on = chip.dataset.category === (categoryId ?? '')
      chip.classList.toggle('on', on)
      chip.setAttribute('aria-pressed', String(on))
    }
    name.input.maxLength = category ? CATEGORY_MAX : NAME_MAX
    name.input.placeholder = category ? '' : fallback
    topic.box.hidden = category
    where.hidden = category || !categories.length
    closedRow.row.hidden = category
    e2eeRow.row.hidden = kind !== 'text'
    // An encrypted room is private: said by its switch, which cannot be turned off meanwhile.
    const sealed = kind === 'text' && encrypted
    closedRow.input.checked = sealed || closed
    closedRow.input.disabled = sealed
    about.hidden = !category || !!rename
    go.textContent = rename ? tr('Renommer', 'Rename') : category ? tr('Créer la catégorie', 'Create category') : tr('Créer le salon', 'Create the room')
    go.disabled = category && !name.input.value.trim()
  }
  name.input.addEventListener('input', () => { go.disabled = kind === 'category' && !name.input.value.trim() })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const typed = name.input.value.trim()
    if (kind === 'category' && !typed) return
    made.close()
    if (!online() || net.base !== base || !placeCaps().manageChannels) {
      showNoticeToast(t.roomForbidden, 'warn')
      return
    }
    if (rename) {
      if (typed !== rename.name) net.send({ t: 'category', op: 'rename', id: rename.id, name: typed })
      return
    }
    if (kind === 'category') {
      net.send({ t: 'category', op: 'create', name: typed })
      return
    }
    roomPeopleState.browseHall = false
    askRoom({ kind, name: typed || fallback, topic: cleanTopic(topic.input.value), categoryId, closed, encrypted: kind === 'text' && encrypted })
    paint()
  })

  form.append(...(rename ? [] : [kinds]), name.box, topic.box, where, closedRow.row, e2eeRow.row, about, foot)
  made.card.append(form)
  sync()
  name.input.focus()
  if (rename) name.input.select()
}
