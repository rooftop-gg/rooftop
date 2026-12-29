/** Settings: a server's emojis, AFK room and staff. */
import { baseKey } from '../../spaces'
import { isUnchecked } from '../../runtime/upload'
import { play as sound } from '../../runtime/sounds'
import { CUSTOM_EMOJIS_MAX, cleanCustomEmojiName } from '../../../../shared/protocol'
import { icon } from '../../icons'
import { glyphButton, textButton } from '../../buttons'
import { t } from '../../words'
import { act, make, net } from '../core'
import '../shell'
import { agentsState, card, customEmojiImg, kw, modLogOf, placeCaps, segmented, setRow, tr } from '../index'
import { modLogList } from '../spaces/mod-log'

function clearEmojiMgrDraft(): void {
  if (agentsState.emojiMgrPreviewUrl) { URL.revokeObjectURL(agentsState.emojiMgrPreviewUrl); agentsState.emojiMgrPreviewUrl = '' }
  agentsState.emojiMgrFile = null
  agentsState.emojiMgrName = ''
  agentsState.emojiMgrError = ''
}

export function serverEmojisCard(again: () => void): HTMLElement {
  const list = net.emojis
  const box = make('div', 'sbox emoji-mgr-card')
  const head = make('div', 'dev-head')
  const headLeft = make('div', 'dev-head-left')
  headLeft.append(
    make('h4', '', tr('Emojis du serveur', 'Server emojis')),
    make('span', 'dev-count', `${list.length} / ${CUSTOM_EMOJIS_MAX}`),
  )
  head.append(headLeft)
  box.append(head)

  const form = make('form', 'emoji-mgr-form')
  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = 'image/png,image/webp,image/gif,image/jpeg'
  fileInput.hidden = true

  const pickBtn = make('button', 'b b-soft b-sm emoji-mgr-pick')
  pickBtn.type = 'button'
  if (agentsState.emojiMgrPreviewUrl) {
    const prev = document.createElement('img')
    prev.className = 'custom-emoji emoji-mgr-preview'
    prev.src = agentsState.emojiMgrPreviewUrl
    prev.alt = ''
    pickBtn.append(prev, make('span', '', tr('Changer', 'Change')))
  } else {
    pickBtn.innerHTML = icon('image-plus')
    pickBtn.append(make('span', '', tr('Choisir une image', 'Choose image')))
  }
  pickBtn.addEventListener('click', () => fileInput.click())

  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0]
    if (!f) return
    if (agentsState.emojiMgrPreviewUrl) URL.revokeObjectURL(agentsState.emojiMgrPreviewUrl)
    agentsState.emojiMgrFile = f
    agentsState.emojiMgrPreviewUrl = URL.createObjectURL(f)
    if (!agentsState.emojiMgrName) {
      const stem = f.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
      if (stem.length >= 2) agentsState.emojiMgrName = stem
    }
    agentsState.emojiMgrError = ''
    again()
  })

  const nameInput = make('input', 'emoji-mgr-in') as HTMLInputElement
  nameInput.value = agentsState.emojiMgrName
  nameInput.placeholder = tr('nom_emoji (ex: gg_wp)', 'emoji_name (e.g. gg_wp)')
  nameInput.maxLength = 32
  nameInput.spellcheck = false
  nameInput.autocomplete = 'off'
  nameInput.addEventListener('input', () => {
    agentsState.emojiMgrName = nameInput.value.toLowerCase().replace(/[^a-z0-9_]/g, '')
    if (nameInput.value !== agentsState.emojiMgrName) nameInput.value = agentsState.emojiMgrName
    agentsState.emojiMgrError = ''
  })

  const addBtn = make('button', 'b b-main b-sm', agentsState.emojiMgrBusy ? '…' : tr('Ajouter', 'Add'))
  addBtn.type = 'submit'
  addBtn.disabled = agentsState.emojiMgrBusy || list.length >= CUSTOM_EMOJIS_MAX

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (agentsState.emojiMgrBusy) return
    const clean = cleanCustomEmojiName(nameInput.value)
    if (!clean) {
      agentsState.emojiMgrError = tr('Nom invalide : 2 à 32 caractères (a-z, 0-9, _).', 'Invalid name: 2 to 32 chars (a-z, 0-9, _).')
      again()
      return
    }
    if (!agentsState.emojiMgrFile) {
      agentsState.emojiMgrError = tr('Choisis une image PNG, WebP ou GIF.', 'Choose a PNG, WebP, or GIF image.')
      again()
      return
    }
    agentsState.emojiMgrBusy = true
    agentsState.emojiMgrError = ''
    again()
    try {
      const ref = await net.uploadFile(agentsState.emojiMgrFile, agentsState.emojiMgrFile.name, 128, 128)
      net.send({ t: 'emoji', op: 'add', name: clean, fileId: ref.id })
      clearEmojiMgrDraft()
      sound('tick')
    } catch (error) {
      agentsState.emojiMgrError = isUnchecked(error) ? t.scanUnavailable : tr("Impossible d'envoyer cet emoji.", 'Failed to upload this emoji.')
    } finally {
      agentsState.emojiMgrBusy = false
      again()
    }
  })

  form.append(fileInput, pickBtn, nameInput, addBtn)
  box.append(form)
  if (agentsState.emojiMgrError) box.append(make('p', 'bad prof-err', agentsState.emojiMgrError))

  if (!list.length) {
    box.append(make('p', 'dev-empty', tr('Aucun emoji personnalisé pour le moment.', 'No custom emojis yet.')))
  } else {
    const grid = make('div', 'emoji-mgr-list')
    for (const ce of list) {
      const row = make('div', 'emoji-mgr-row')
      row.append(customEmojiImg(ce, 'emoji-mgr-thumb'), make('code', 'emoji-mgr-code', `:${ce.name}:`))
      const delBtn = glyphButton('b b-quiet b-icon b-sm warn', 'trash-2', tr('Supprimer', 'Delete'), () => {
        net.send({ t: 'emoji', op: 'delete', id: ce.id })
        sound('tick')
      })
      row.append(delBtn)
      grid.append(row)
    }
    box.append(grid)
  }
  return kw(box, 'emoji emojis custom serveur shortcode sticker')
}

/** Server AFK channel and inactivity auto-move timeout settings (place owner or staff). */
export function serverAfkCard(again: () => void): HTMLElement {
  const voiceChans = net.channels
    .filter((c) => c.kind === 'voice')
    .sort((a, b) => a.position - b.position)
  const curAfkId = net.info?.afkChannelId ?? ''
  const curTimeout = net.info?.afkTimeoutSecs ?? 0

  const select = make('select', 'sselect') as HTMLSelectElement
  const noneOpt = make('option', '', tr('Aucun', 'None')) as HTMLOptionElement
  noneOpt.value = ''
  if (!curAfkId) noneOpt.selected = true
  select.append(noneOpt)
  for (const ch of voiceChans) {
    const opt = make('option', '', ch.name) as HTMLOptionElement
    opt.value = ch.id
    if (ch.id === curAfkId) opt.selected = true
    select.append(opt)
  }
  select.addEventListener('change', () => {
    const nextId = select.value || null
    net.send({ t: 'settings', afkChannelId: nextId })
    sound('tick')
  })

  const timeouts: Array<[number, string]> = [
    [0, tr('Désactivé', 'Off')],
    [60, '1 min'],
    [300, '5 min'],
    [900, '15 min'],
    [1800, '30 min'],
    [3600, tr('1 h', '1 hr')],
  ]
  const pills = segmented(
    timeouts.map(([secs, label]) => ({
      label,
      on: curTimeout === secs,
      pick: () => {
        net.send({ t: 'settings', afkTimeoutSecs: secs })
        sound('tick')
        again()
      },
    })),
  )

  return kw(
    card(
      tr('Salon AFK & inactivité', 'AFK channel & inactivity'),
      kw(
        setRow(
          tr('Salon AFK', 'AFK channel'),
          tr('Salon vocal silencieux vers lequel déplacer les membres inactifs.', 'Muted voice channel where idle members are moved.'),
          select,
        ),
        'afk salon vocal channel inactivite',
      ),
      kw(
        setRow(
          tr("Délai d'inactivité", 'Inactivity timeout'),
          tr('Déplace automatiquement après cette durée sans activité vocale.', 'Automatically moves idle voice members after this duration.'),
          pills,
        ),
        'afk delai inactivite timeout auto move',
      ),
    ),
    'afk salon vocal inactivite timeout serveur server',
  )
}

/** The server's own mods and banned, for whoever leads it: only its admin removes a mod, and lifting a ban takes the line away at once. */
/** Who is banned from the server, why, and lifting it. */
export function serverBansCard(): HTMLElement {
  const bannedList = [...net.members.values()].filter((m) => m.banned)
  const caps = placeCaps()
  const canEditNotes = caps.banMembers || caps.removeMembers
  const banRows = bannedList.map((m) => {
    const wrap = make('div', 'ban-row')
    const top = make('div', 'ban-row-top')
    const who = make('b', 'ban-row-name', m.name)
    const actions = make('div', 'ban-row-acts')
    const noteDisplay = make('div', `ban-note-box${m.banNote ? '' : ' empty'}`)
    const renderNoteText = (text: string): void => {
      noteDisplay.classList.toggle('empty', !text)
      noteDisplay.textContent = text || tr('Ajouter un commentaire…', 'Add a note…')
    }
    renderNoteText(m.banNote ?? '')

    const editor = make('div', 'ban-note-editor')
    editor.hidden = true
    const input = make('input', 'sinput ban-note-input') as HTMLInputElement
    input.type = 'text'
    input.maxLength = 240
    input.placeholder = tr('Motif ou commentaire (visible par les admins et modos)…', 'Reason or note (visible to admins and mods)…')
    const saveBtn = make('button', 'b b-main b-sm', tr('Enregistrer', 'Save'))
    saveBtn.type = 'button'
    const cancelBtn = make('button', 'b b-soft b-sm', tr('Annuler', 'Cancel'))
    cancelBtn.type = 'button'

    const closeEditor = (): void => {
      editor.hidden = true
      noteDisplay.hidden = false
    }
    const openEditor = (): void => {
      if (!canEditNotes) return
      input.value = m.banNote ?? ''
      noteDisplay.hidden = true
      editor.hidden = false
      requestAnimationFrame(() => { input.focus(); input.select() })
    }
    const submitNote = (): void => {
      const clean = input.value.trim()
      net.send({ t: 'moderate', op: 'ban-note', member: m.id, note: clean })
      m.banNote = clean || undefined
      renderNoteText(clean)
      closeEditor()
    }
    saveBtn.addEventListener('click', submitNote)
    cancelBtn.addEventListener('click', closeEditor)
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submitNote() }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeEditor() }
    })
    editor.append(input, saveBtn, cancelBtn)

    if (canEditNotes) {
      const editBtn = make('button', 'b b-soft b-sm ban-note-edit')
      editBtn.type = 'button'
      editBtn.innerHTML = icon('pencil')
      editBtn.append(make('span', '', m.banNote ? tr('Modifier', 'Edit') : tr('Commentaire', 'Note')))
      editBtn.addEventListener('click', openEditor)
      noteDisplay.addEventListener('click', openEditor)
      actions.append(editBtn)
    }
    actions.append(act(t.lift, false, () => { net.send({ t: 'moderate', op: 'unban', member: m.id }); wrap.remove() }))
    top.append(who, actions)
    wrap.append(top)
    if (m.banNote || canEditNotes) wrap.append(noteDisplay, editor)
    return wrap
  })
  return card(tr('Membres bannis', 'Banned members'), ...(banRows.length ? banRows : [make('p', 'ssm-hint', tr('Aucun bannissement actif sur ce serveur.', 'No active bans on this server.'))]))
}

export const serverAuditKey = (base: string): string => `server:${baseKey(base)}`

type AuditFilter = 'all' | 'mod' | 'move' | 'config'
let auditLogFilter: AuditFilter = 'all'

const AUDIT_MOD_ACTIONS = new Set(['kick', 'remove', 'ban', 'unban', 'ban-note', 'mute', 'unmute', 'deafen', 'undeafen', 'pause', 'unpause', 'delete', 'purge', 'report-dismiss'])
const AUDIT_CONFIG_ACTIONS = new Set(['mod', 'unmod', 'transfer', 'slow', 'close', 'open', 'rotate-key', 'let', 'revoke', 'kick-mods', 'kick-open', 'user-limit', 'bitrate', 'region', 'no-guests', 'guests', 'role-create', 'role-update', 'role-delete', 'role-reorder', 'role-assign', 'role-preset', 'role-override', 'role-override-clear', 'webhook-create', 'webhook-pause', 'webhook-resume', 'webhook-rotate', 'webhook-delete'])

/** Server Audit Log card inside Server Settings (admins, mods, and hub staff). */
export function serverAuditLogCard(again: () => void): HTMLElement {
  const loaded = modLogOf.get(serverAuditKey(net.base))
  const allEntries = loaded ?? []
  const filtered = allEntries.filter((entry) => {
    if (auditLogFilter === 'all') return true
    if (auditLogFilter === 'mod') return AUDIT_MOD_ACTIONS.has(entry.action)
    if (auditLogFilter === 'move') return entry.action === 'move'
    return AUDIT_CONFIG_ACTIONS.has(entry.action)
  })

  const box = make('div', 'sbox audit-log-card')
  const head = make('div', 'dev-head')
  const headLeft = make('div', 'dev-head-left')
  headLeft.append(
    make('h4', '', tr('Journal du serveur', 'Server audit log')),
    make('span', 'dev-count', loaded === undefined ? '…' : String(filtered.length)),
  )
  const refreshBtn = make('button', 'b b-quiet b-sm')
  refreshBtn.type = 'button'
  refreshBtn.innerHTML = icon('refresh-cw')
  refreshBtn.append(make('span', '', tr('Actualiser', 'Refresh')))
  refreshBtn.addEventListener('click', () => {
    net.send({ t: 'modlog', channel: '' })
    sound('tick')
  })
  head.append(headLeft, refreshBtn)
  box.append(head)

  const filters: Array<[AuditFilter, string]> = [
    ['all', tr('Tout', 'All')],
    ['mod', tr('Exclusions & Bans', 'Kicks & Bans')],
    ['move', tr('Déplacements', 'Moves')],
    ['config', tr('Rôles & Salons', 'Roles & Rooms')],
  ]
  const filterRow = make('div', 'audit-log-filters')
  for (const [key, label] of filters) {
    const pill = textButton(`b b-sm ${auditLogFilter === key ? 'b-main' : 'b-soft'}`, label, () => {
      auditLogFilter = key
      again()
    })
    filterRow.append(pill)
  }
  box.append(filterRow)

  if (loaded === undefined) {
    box.append(make('p', 'dev-empty', tr('Chargement…', 'Loading…')))
  } else if (!filtered.length) {
    box.append(make('p', 'dev-empty', tr('Aucune action enregistrée.', 'No audit entries yet.')))
  } else {
    const list = modLogList(filtered, true)
    box.append(list)
  }
  return kw(box, 'journal audit log serveur modération kick ban move')
}
