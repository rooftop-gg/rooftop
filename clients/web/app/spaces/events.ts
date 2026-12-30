/**
 * server scheduled events modal:
 * - Events list / empty state with clean event cards (header with "Create Event", cards with Interested toggle, Share, and... menu)
 * - 3-step creation/edit wizard with progress bar: 1. Location -> 2. Event Info -> 3. Review preview
 * - Final Share & Personal Calendar screen: copy invite link + 1-click Google Calendar, Outlook, Apple/.ics (always instant, zero OAuth/spinner)
 */

import {
  buildEventIcs, eventShareUrl, googleCalendarEventUrl, outlookCalendarEventUrl, webcalUrl,
} from '../../../../shared/events'
import {
  isEventUpcomingOrLive, type EventLocationKind, type EventRecurrence, type EventRecurrenceFreq,
  type ServerEvent,
} from '../../../../shared/protocol'
import { spaceSlug } from '../../../../shared/spaces'
import { glyphButton, textButton } from '../../buttons'
import { icon } from '../../icons'
import { rooftopEmojiNode, setEmojiText } from '../../runtime/emoji-sprites'
import { locale } from '../../words'
import { $, addresses, make, net, rooftop } from '../core'
import {
  inVoiceHere, leads, menu, online, paint, placeCaps, requestJoinRoom, showNoticeToast, tr,
} from '../index'
import {
  calendarDaysInMonth, calendarFirstDowMon0, formatYmd, isOffQuarterHour,
  isPastCalendarDay, localTodayYmd, parseLocalDateTimeMs, parseYmd,
} from './events-picker'

type EventsView = 'list' | 'step1' | 'step2' | 'step3' | 'share'

interface EventsModalState {
  open: boolean
  view: EventsView
  focusEventId: string | null
  editingEventId: string | null
  shareEvent: ServerEvent | null
  pendingMatch: { title: string; startAt: number } | null
  calendarFeedUrl: { base: string; url: string } | null
  // Wizard draft fields
  locationKind: EventLocationKind | null
  channelId: string
  location: string
  title: string
  desc: string
  date: string
  time: string
  freq: EventRecurrenceFreq
  error: string
  openPicker: 'none' | 'date' | 'time'
  calYear: number
  calMonth: number
}

const state: EventsModalState = {
  open: false,
  view: 'list',
  focusEventId: null,
  editingEventId: null,
  shareEvent: null,
  pendingMatch: null,
  calendarFeedUrl: null,
  locationKind: null,
  channelId: '',
  location: '',
  title: '',
  desc: '',
  date: '',
  time: '',
  freq: 'none',
  error: '',
  openPicker: 'none',
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
}

const rooftopMonogramSrc = (): string =>
  new URL('assets/rooftop-monogram-r.svg', document.baseURI).href

function rooftopRBadge(cls = 'ev-r-badge'): HTMLImageElement {
  const img = make('img', cls) as HTMLImageElement
  img.src = rooftopMonogramSrc()
  img.alt = ''
  img.draggable = false
  return img
}

function emojiButton(cls: string, glyph: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = make('button', cls) as HTMLButtonElement
  btn.type = 'button'
  btn.append(rooftopEmojiNode(glyph, 'ev-btn-emoji'), make('span', '', label))
  btn.addEventListener('click', onClick)
  return btn
}

function canManageEvents(): boolean {
  const c = placeCaps()
  if (c.manageEvents !== undefined) return Boolean(c.manageEvents)
  return Boolean(c.manageServer || c.viewAuditLog || leads())
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toLocalDateInput(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function toLocalTimeInput(ms: number): string {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function defaultStartMs(): number {
  const d = new Date(Date.now() + 60 * 60_000)
  d.setMinutes(0, 0, 0)
  return d.getTime()
}

function formatDiscordWhen(startAt: number): string {
  const target = new Date(startAt)
  const now = new Date()
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  try {
    const timeStr = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(target)
    if (sameDay(target, now)) return tr(`Aujourd'hui à ${timeStr}`, `Today at ${timeStr}`)
    if (sameDay(target, tomorrow)) return tr(`Demain à ${timeStr}`, `Tomorrow at ${timeStr}`)
    const dateStr = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(target)
    return tr(`${dateStr} à ${timeStr}`, `${dateStr} at ${timeStr}`)
  } catch {
    return target.toLocaleString()
  }
}

function recurrenceLabel(rec?: EventRecurrence): string {
  if (!rec || rec.freq === 'none') return ''
  switch (rec.freq) {
    case 'daily': return tr('Tous les jours', 'Every day')
    case 'weekly': return tr('Toutes les semaines', 'Every week')
    case 'biweekly': return tr('Toutes les 2 semaines', 'Every 2 weeks')
    case 'monthly': return tr('Tous les mois', 'Every month')
    default: return ''
  }
}

function currentShareUrl(ev: ServerEvent): string {
  const slug = spaceSlug(addresses.front, net.base)
  return eventShareUrl({
    base: net.base,
    placeSlug: slug || undefined,
    site: slug ? addresses.site : undefined,
    inviteKey: net.invite || undefined,
    eventId: ev.id,
  })
}

function downloadEventIcs(ev: ServerEvent): void {
  const placeName = net.info?.name || 'Rooftop'
  const slug = spaceSlug(addresses.front, net.base) || undefined
  const chName = ev.channelId ? net.channels.find((c) => c.id === ev.channelId)?.name : undefined
  const ics = buildEventIcs(ev, {
    placeName,
    placeSlug: slug,
    channelName: chName,
    eventUrl: currentShareUrl(ev),
  })
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `rooftop-event-${ev.id || 'event'}.ics`
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function draftStartEnd(): { startAt: number; endAt: number } | null {
  const startAt = parseLocalDateTimeMs(state.date, state.time || '21:00')
  if (startAt === null) return null
  return { startAt, endAt: startAt + 60 * 60_000 }
}

function draftEventPreview(): ServerEvent {
  const times = draftStartEnd() ?? { startAt: defaultStartMs(), endAt: defaultStartMs() + 60 * 60_000 }
  const kind: EventLocationKind = state.locationKind === 'external' ? 'external' : 'voice'
  return {
    id: state.editingEventId ?? 'preview',
    title: state.title.trim() || tr('Mon événement', 'My event'),
    description: state.desc.trim(),
    startAt: times.startAt,
    endAt: times.endAt,
    locationKind: kind,
    ...(kind === 'voice' ? { channelId: state.channelId } : { location: state.location.trim() }),
    ...(state.freq !== 'none' ? { recurrence: { freq: state.freq } } : {}),
    status: 'scheduled',
    createdBy: net.me ?? '',
    createdAt: Date.now(),
    invitedMemberIds: [],
    invitedRoleIds: [],
    rsvps: [],
  }
}

function syncCalMonthFromDate(): void {
  const parts = state.date.split('-').map(Number)
  if (parts.length === 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    state.calYear = parts[0]!
    state.calMonth = Math.max(0, Math.min(11, parts[1]! - 1))
  } else {
    const now = new Date()
    state.calYear = now.getFullYear()
    state.calMonth = now.getMonth()
  }
}

function formatDateButtonLabel(ymd: string): string {
  const parsed = parseYmd(ymd)
  if (!parsed) return ymd
  const d = new Date(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0)
  if (Number.isNaN(d.getTime())) return ymd
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(d)
}

function weekdayShortLabels(): string[] {
  // 2024-01-01 is a Monday; iterate Mon..Sun at local noon to stay immune to midnight DST transitions
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  return Array.from({ length: 7 }, (_, i) => {
    const raw = fmt.format(new Date(2024, 0, 1 + i, 12, 0, 0)).replace(/\.$/, '')
    return raw.charAt(0).toUpperCase() + raw.slice(1)
  })
}

function renderDateCalendarPanel(): HTMLElement {
  const pop = make('div', 'ev-picker-pop ev-cal-pop')
  const head = make('div', 'ev-cal-head')
  const prevBtn = glyphButton('b b-quiet b-icon b-sm', 'chevron-left', tr('Mois précédent', 'Previous month'), () => {
    state.calMonth -= 1
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1 }
    paintEventsModal()
  })
  const nextBtn = glyphButton('b b-quiet b-icon b-sm', 'chevron-right', tr('Mois suivant', 'Next month'), () => {
    state.calMonth += 1
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1 }
    paintEventsModal()
  })
  const monthRaw = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' })
    .format(new Date(state.calYear, state.calMonth, 1, 12, 0, 0))
  const monthTitle = monthRaw.charAt(0).toUpperCase() + monthRaw.slice(1)
  head.append(prevBtn, make('strong', 'ev-cal-title', monthTitle), nextBtn)
  pop.append(head)

  const wkRow = make('div', 'ev-cal-grid ev-cal-wk')
  for (const label of weekdayShortLabels()) wkRow.append(make('span', 'ev-cal-wd', label))
  pop.append(wkRow)

  const grid = make('div', 'ev-cal-grid')
  const firstDow = calendarFirstDowMon0(state.calYear, state.calMonth)
  const daysInMonth = calendarDaysInMonth(state.calYear, state.calMonth)
  const todayYmd = localTodayYmd()

  for (let i = 0; i < firstDow; i += 1) grid.append(make('span', 'ev-cal-pad'))
  for (let day = 1; day <= daysInMonth; day += 1) {
    const ymd = formatYmd(state.calYear, state.calMonth + 1, day)
    const isPast = isPastCalendarDay(ymd, todayYmd)
    const isToday = ymd === todayYmd
    const isSelected = ymd === state.date
    const btn = make(
      'button',
      `ev-cal-day${isSelected ? ' on' : ''}${isToday ? ' today' : ''}${isPast ? ' past' : ''}`,
      String(day),
    ) as HTMLButtonElement
    btn.type = 'button'
    btn.disabled = isPast
    btn.addEventListener('click', () => {
      state.date = ymd
      state.openPicker = 'none'
      paintEventsModal()
    })
    grid.append(btn)
  }
  pop.append(grid)
  return pop
}

function renderTimeSlotsPanel(): HTMLElement {
  const pop = make('div', 'ev-picker-pop ev-time-pop')
  if (isOffQuarterHour(state.time)) {
    const customBtn = make('button', 'ev-time-slot on', state.time) as HTMLButtonElement
    customBtn.type = 'button'
    customBtn.addEventListener('click', () => {
      state.openPicker = 'none'
      paintEventsModal()
    })
    pop.append(customBtn)
  }
  const grid = make('div', 'ev-time-grid')
  let selectedBtn: HTMLButtonElement | null = null
  for (let mins = 0; mins < 24 * 60; mins += 15) {
    const hh = String(Math.floor(mins / 60)).padStart(2, '0')
    const mm = String(mins % 60).padStart(2, '0')
    const val = `${hh}:${mm}`
    const on = val === state.time
    const btn = make('button', `ev-time-slot${on ? ' on' : ''}`, val) as HTMLButtonElement
    btn.type = 'button'
    btn.addEventListener('click', () => {
      state.time = val
      state.openPicker = 'none'
      paintEventsModal()
    })
    if (on) selectedBtn = btn
    grid.append(btn)
  }
  pop.append(grid)
  if (selectedBtn) {
    queueMicrotask(() => selectedBtn?.scrollIntoView({ block: 'center' }))
  }
  return pop
}

function startCreateWizard(): void {
  const start = defaultStartMs()
  const firstVoice = net.channels.find((c) => c.kind === 'voice')
  state.editingEventId = null
  state.locationKind = null
  state.channelId = firstVoice?.id ?? ''
  state.location = ''
  state.title = ''
  state.desc = ''
  state.date = toLocalDateInput(start)
  state.time = toLocalTimeInput(start)
  state.freq = 'none'
  state.error = ''
  state.openPicker = 'none'
  syncCalMonthFromDate()
  state.view = 'step1'
  paintEventsModal()
}

function startEditWizard(ev: ServerEvent): void {
  state.editingEventId = ev.id
  state.locationKind = ev.locationKind
  state.channelId = ev.channelId ?? (net.channels.find((c) => c.kind === 'voice')?.id ?? '')
  state.location = ev.location ?? ''
  state.title = ev.title
  state.desc = ev.description
  state.date = toLocalDateInput(ev.startAt)
  state.time = toLocalTimeInput(ev.startAt)
  state.freq = ev.recurrence?.freq ?? 'none'
  state.error = ''
  state.openPicker = 'none'
  syncCalMonthFromDate()
  state.view = 'step1'
  paintEventsModal()
}

function openShareView(ev: ServerEvent): void {
  state.shareEvent = ev
  state.view = 'share'
  if (!state.calendarFeedUrl || state.calendarFeedUrl.base !== net.base) {
    net.send({ t: 'event_calendar_token' })
  }
  paintEventsModal()
}

function submitWizard(): void {
  const times = draftStartEnd()
  const title = state.title.trim()
  if (!title || !times) {
    state.error = tr('Date ou heure invalide.', 'Invalid date or time.')
    state.view = 'step2'
    paintEventsModal()
    return
  }
  const kind: EventLocationKind = state.locationKind === 'external' ? 'external' : 'voice'
  const recurrence: EventRecurrence | undefined = state.freq !== 'none' ? { freq: state.freq } : undefined
  if (state.editingEventId) {
    net.send({
      t: 'event_update',
      id: state.editingEventId,
      title,
      description: state.desc.trim(),
      startAt: times.startAt,
      endAt: times.endAt,
      locationKind: kind,
      ...(kind === 'voice' ? { channelId: state.channelId } : { location: state.location.trim() }),
      recurrence: recurrence ?? null,
    })
    showNoticeToast(tr('Événement mis à jour.', 'Event updated.'), 'info')
    state.editingEventId = null
    state.view = 'list'
    paintEventsModal()
    return
  }

  net.send({
    t: 'event_create',
    title,
    description: state.desc.trim(),
    startAt: times.startAt,
    endAt: times.endAt,
    locationKind: kind,
    ...(kind === 'voice' ? { channelId: state.channelId } : { location: state.location.trim() }),
    ...(recurrence ? { recurrence } : {}),
  })
  const draft = draftEventPreview()
  state.pendingMatch = { title, startAt: times.startAt }
  openShareView(draft)
}

export function closeEventsModal(): void {
  if (!state.open) return
  state.open = false
  state.focusEventId = null
  menu.close()
  const host = $('#eventsmodal')
  host.hidden = true
  host.replaceChildren()
}

export function openEventsModal(opts: { focusEventId?: string } = {}): void {
  if (!online()) return
  state.open = true
  state.focusEventId = opts.focusEventId ?? null
  state.view = 'list'
  net.send({ t: 'events' })
  paintEventsModal()
}

function renderProgressSteps(active: 1 | 2 | 3): HTMLElement {
  const wrap = make('div', 'ev-steps')
  const items: Array<[1 | 2 | 3, string]> = [
    [1, tr('Emplacement', 'Location')],
    [2, tr("Infos de l'événement", 'Event info')],
    [3, tr('Vérification', 'Review')],
  ]
  for (const [idx, label] of items) {
    const step = make('div', `ev-step${idx === active ? ' active' : idx < active ? ' done' : ''}`)
    step.append(make('span', 'ev-step-bar'), make('span', 'ev-step-label', label))
    wrap.append(step)
  }
  return wrap
}

function renderCardPreview(ev: ServerEvent, interactive: boolean, canManage: boolean): HTMLElement {
  const card = make('article', `ev-card${ev.status === 'live' ? ' live' : ''}${state.focusEventId === ev.id ? ' focused' : ''}`)
  card.dataset.eventId = ev.id
  const startAt = ev.nextStartAt ?? ev.startAt
  const myId = net.me ?? ''
  const isInterested = ev.rsvps.some((r) => r.memberId === myId && (r.status === 'interested' || r.status === 'going'))
  const count = ev.rsvps.filter((r) => r.status === 'interested' || r.status === 'going').length

  const top = make('div', 'ev-card-top')
  const whenWrap = make('div', 'ev-when')
  const calIco = make('span', `ev-when-ico${ev.status === 'live' ? ' live' : ''}`)
  calIco.append(rooftopEmojiNode(ev.status === 'live' ? '🔴' : '📅', 'ev-inline-emoji'))
  const whenText = ev.status === 'live'
    ? tr('En cours maintenant', 'Happening now')
    : formatDiscordWhen(startAt)
  whenWrap.append(calIco, make('span', 'ev-when-text', whenText))
  const rec = recurrenceLabel(ev.recurrence)
  if (rec) whenWrap.append(make('span', 'ev-pill series', rec))

  const right = make('div', 'ev-card-count')
  const usrIco = make('span', 'ev-count-ico')
  usrIco.innerHTML = icon('users')
  right.append(usrIco, make('span', '', String(count)))
  top.append(whenWrap, right)
  card.append(top)

  const titleEl = make('h4', 'ev-title')
  setEmojiText(titleEl, ev.title)
  card.append(titleEl)
  if (ev.description) {
    const descEl = make('p', 'ev-desc')
    setEmojiText(descEl, ev.description)
    card.append(descEl)
  }

  const foot = make('div', 'ev-card-foot')
  const voiceCh = ev.locationKind === 'voice' && ev.channelId ? net.channels.find((c) => c.id === ev.channelId) : undefined
  const locEl = make('div', 'ev-loc')
  const locMark = ev.locationKind === 'voice'
    ? rooftopRBadge('ev-r-badge')
    : rooftopEmojiNode('📍', 'ev-inline-emoji')
  if (voiceCh && interactive) {
    const btn = make('button', `ev-loc-btn${inVoiceHere(voiceCh.id) ? ' on' : ''}`) as HTMLButtonElement
    btn.type = 'button'
    const nameSpan = make('span', '')
    setEmojiText(nameSpan, voiceCh.name)
    btn.append(locMark, nameSpan)
    btn.addEventListener('click', () => {
      closeEventsModal()
      requestJoinRoom(voiceCh.id)
    })
    locEl.append(btn)
  } else {
    const textSpan = make('span', 'ev-loc-text')
    setEmojiText(textSpan, voiceCh?.name || ev.location || tr('Salon vocal', 'Voice channel'))
    locEl.append(locMark, textSpan)
  }
  foot.append(locEl)

  if (interactive) {
    const acts = make('div', 'ev-card-acts')
    if (canManage) {
      const tag = `ev-more-${ev.id}`
      const moreBtn = glyphButton('b b-soft b-icon b-sm', 'more', tr('Options', 'Options'), (e) => {
        e.stopPropagation()
        if (menu.open && menu.tag === tag) {
          menu.close()
          return
        }
        menu.openFrom(moreBtn, (box) => {
          box.append(
            menu.item({
              icon: 'pencil',
              label: tr('Modifier', 'Edit'),
              run: () => startEditWizard(ev),
            }),
            menu.item({
              icon: 'link',
              label: tr('Copier le lien', 'Copy link'),
              run: () => {
                void rooftop.copy(currentShareUrl(ev))
                showNoticeToast(tr('Lien de l’événement copié.', 'Event link copied.'), 'info')
              },
            }),
            menu.sep(),
            menu.item({
              icon: 'trash-2',
              label: tr('Supprimer', 'Delete'),
              danger: true,
              run: () => {
                net.send({ t: 'event_delete', id: ev.id })
                showNoticeToast(tr('Événement supprimé.', 'Event deleted.'), 'info')
              },
            }),
          )
        }, { tag, classes: ['over-viewer'] })
      })
      acts.append(moreBtn)
    }
    const shareBtn = make('button', 'b b-soft b-sm ev-act-btn') as HTMLButtonElement
    shareBtn.type = 'button'
    const shIco = make('span', 'ev-btn-ico')
    shIco.innerHTML = icon('external-link')
    shareBtn.append(shIco, make('span', '', tr('Partager', 'Share')))
    shareBtn.addEventListener('click', () => openShareView(ev))
    acts.append(shareBtn)

    const intBtn = make('button', `b b-sm ev-int-btn${isInterested ? ' on' : ' b-soft'}`) as HTMLButtonElement
    intBtn.type = 'button'
    const ckIco = make('span', 'ev-btn-ico')
    ckIco.innerHTML = icon(isInterested ? 'check' : 'bell')
    intBtn.append(ckIco, make('span', '', tr('Intéressé(e)', 'Interested')))
    intBtn.addEventListener('click', () => {
      net.send({ t: 'event_rsvp', id: ev.id, status: isInterested ? 'none' : 'interested' })
    })
    acts.append(intBtn)
    foot.append(acts)
  }
  card.append(foot)
  return card
}

function renderListView(canManage: boolean): HTMLElement {
  const panel = make('div', 'ev-panel')
  const upcoming = net.events.filter((e) => isEventUpcomingOrLive(e, Date.now()))

  const head = make('header', 'ev-head')
  const left = make('div', 'ev-head-left')
  const ico = make('span', 'ev-head-ico')
  ico.append(rooftopEmojiNode('📅', 'ev-head-emoji'))
  const heading = upcoming.length === 0
    ? tr('Événements', 'Events')
    : upcoming.length === 1
      ? tr('1 événement', '1 event')
      : tr(`${upcoming.length} événements`, `${upcoming.length} events`)
  left.append(ico, make('h3', '', heading))
  if (canManage) {
    left.append(make('span', 'ev-head-sep'))
    left.append(textButton('b b-main b-sm', tr('Créer un événement', 'Create event'), () => startCreateWizard()))
  }
  head.append(left, glyphButton('b b-quiet b-icon b-sm', 'x', tr('Fermer', 'Close'), () => closeEventsModal()))
  panel.append(head)

  const body = make('div', 'ev-body')
  if (!upcoming.length) {
    const empty = make('div', 'ev-empty')
    empty.append(
      make('h4', '', tr('Aucun événement à venir.', 'No upcoming events.')),
      make('p', '', tr('Programme un événement pour n’importe quelle activité prévue sur ton serveur.', 'Schedule an event for any planned activity on your server.')),
    )
    body.append(empty)
  } else {
    const list = make('div', 'ev-list')
    for (const ev of upcoming) list.append(renderCardPreview(ev, true, canManage))
    body.append(list)
  }
  panel.append(body)
  return panel
}

function renderStep1View(): HTMLElement {
  const panel = make('div', 'ev-panel ev-wizard')
  const body = make('div', 'ev-body')
  body.append(renderProgressSteps(1))
  body.append(
    make('h3', 'ev-wiz-title', tr('Où se trouve ton événement ?', 'Where is your event?')),
    make('p', 'ev-wiz-sub', tr('Ainsi, personne ne se perd en chemin.', 'So no one gets lost on the way.')),
  )

  const voiceChans = net.channels.filter((c) => c.kind === 'voice')
  const makeRadioCard = (kind: EventLocationKind, mark: Node, title: string, sub: string): HTMLElement => {
    const selected = state.locationKind === kind
    const card = make('button', `ev-radio-card${selected ? ' on' : ''}`) as HTMLButtonElement
    card.type = 'button'
    const dot = make('span', `ev-radio-dot${selected ? ' on' : ''}`)
    const textCol = make('div', 'ev-radio-text')
    const headRow = make('div', 'ev-radio-head')
    headRow.append(mark, make('b', '', title))
    textCol.append(headRow, make('small', '', sub))
    card.append(dot, textCol)
    card.addEventListener('click', () => {
      state.locationKind = kind
      if (kind === 'voice' && !state.channelId && voiceChans[0]) state.channelId = voiceChans[0].id
      paintEventsModal()
    })
    return card
  }

  body.append(
    makeRadioCard('voice', rooftopRBadge('ev-r-badge'), tr('Salon vocal', 'Voice channel'), tr("Rejoins tes ami(e)s en vocal, vidéo, partage d'écran et Go Live.", 'Hang out with voice, video, screen sharing, and Go Live.')),
    makeRadioCard('external', rooftopEmojiNode('📍', 'ev-inline-emoji'), tr('Ailleurs', 'Somewhere else'), tr('Salon textuel, lien externe ou en personne.', 'Text channel, external link, or in person.')),
  )

  if (state.locationKind === 'voice') {
    const f = make('label', 'ev-field')
    f.append(make('span', 'ev-label', tr('Choisis un salon vocal', 'Select a channel')))
    const sel = make('select', 'ev-input') as HTMLSelectElement
    for (const c of voiceChans) {
      const opt = make('option', '', c.name) as HTMLOptionElement
      opt.value = c.id
      opt.selected = state.channelId === c.id
      sel.append(opt)
    }
    sel.addEventListener('change', () => { state.channelId = sel.value })
    f.append(sel)
    body.append(f)
  } else if (state.locationKind === 'external') {
    const f = make('label', 'ev-field')
    f.append(make('span', 'ev-label', tr('Indique un lieu', 'Enter a location')))
    const inp = make('input', 'ev-input') as HTMLInputElement
    inp.type = 'text'
    inp.maxLength = 200
    inp.placeholder = tr('Ajoute un lieu, un lien ou autre chose.', 'Add a location, link, or something.')
    inp.value = state.location
    inp.addEventListener('input', () => { state.location = inp.value })
    f.append(inp)
    body.append(f)
  }

  const canNext = (state.locationKind === 'voice' && Boolean(state.channelId))
    || (state.locationKind === 'external' && Boolean(state.location.trim()))
  const foot = make('footer', 'ev-wiz-foot end')
  foot.append(
    textButton('b b-soft b-sm', tr('Annuler', 'Cancel'), () => {
      state.view = 'list'
      state.editingEventId = null
      paintEventsModal()
    }),
    (() => {
      const next = textButton('b b-main b-sm', tr('Suivant', 'Next'), () => {
        if (!canNext) return
        state.error = ''
        state.view = 'step2'
        paintEventsModal()
      })
      next.disabled = !canNext
      return next
    })(),
  )
  panel.append(body, foot)
  return panel
}

function renderStep2View(): HTMLElement {
  const panel = make('div', 'ev-panel ev-wizard')
  const body = make('div', 'ev-body')
  body.append(renderProgressSteps(2))
  body.append(
    make('h3', 'ev-wiz-title', tr("C'est quoi, ton événement ?", "What's your event about?")),
    make('p', 'ev-wiz-sub', tr('Décris en détail ton événement.', 'Fill out the details of your event.')),
  )
  if (state.error) body.append(make('p', 'ev-err', state.error))

  const titleField = make('label', 'ev-field')
  titleField.append(make('span', 'ev-label', tr("Sujet de l'événement *", 'Event topic *')))
  const titleIn = make('input', 'ev-input') as HTMLInputElement
  titleIn.type = 'text'
  titleIn.maxLength = 100
  titleIn.placeholder = tr('En quoi consiste ton événement ?', "What's your event?")
  titleIn.value = state.title
  titleIn.addEventListener('input', () => { state.title = titleIn.value })
  titleField.append(titleIn)
  body.append(titleField)

  const dtGrid = make('div', 'ev-grid-2')
  const dateField = make('div', 'ev-field')
  dateField.append(make('span', 'ev-label', tr('Date de début *', 'Start date *')))
  const dateBtn = make('button', `ev-input ev-picker-btn${state.openPicker === 'date' ? ' on' : ''}`) as HTMLButtonElement
  dateBtn.type = 'button'
  dateBtn.dataset.evPicker = 'date'
  const dateIco = make('span', 'ev-picker-ico')
  dateIco.innerHTML = icon('calendar')
  dateBtn.append(make('span', '', formatDateButtonLabel(state.date)), dateIco)
  dateBtn.addEventListener('click', () => {
    if (state.openPicker === 'date') {
      state.openPicker = 'none'
    } else {
      syncCalMonthFromDate()
      state.openPicker = 'date'
    }
    paintEventsModal()
  })
  dateField.append(dateBtn)

  const timeField = make('div', 'ev-field')
  timeField.append(make('span', 'ev-label', tr('Heure de début *', 'Start time *')))
  const timeBtn = make('button', `ev-input ev-picker-btn${state.openPicker === 'time' ? ' on' : ''}`) as HTMLButtonElement
  timeBtn.type = 'button'
  timeBtn.dataset.evPicker = 'time'
  const timeIco = make('span', 'ev-picker-ico')
  timeIco.innerHTML = icon('chevron-down')
  timeBtn.append(make('span', '', state.time || '21:00'), timeIco)
  timeBtn.addEventListener('click', () => {
    state.openPicker = state.openPicker === 'time' ? 'none' : 'time'
    paintEventsModal()
  })
  timeField.append(timeBtn)
  dtGrid.append(dateField, timeField)
  body.append(dtGrid)

  if (state.openPicker === 'date') body.append(renderDateCalendarPanel())
  else if (state.openPicker === 'time') body.append(renderTimeSlotsPanel())

  const freqField = make('label', 'ev-field')
  freqField.append(make('span', 'ev-label', tr("Fréquence de l'événement *", 'Event frequency *')))
  const freqSel = make('select', 'ev-input') as HTMLSelectElement
  const freqs: Array<[EventRecurrenceFreq, string]> = [
    ['none', tr('Ne recommence pas', 'Does not repeat')],
    ['daily', tr('Tous les jours', 'Every day')],
    ['weekly', tr('Toutes les semaines', 'Every week')],
    ['biweekly', tr('Toutes les 2 semaines', 'Every 2 weeks')],
    ['monthly', tr('Tous les mois', 'Every month')],
  ]
  for (const [val, label] of freqs) {
    const opt = make('option', '', label) as HTMLOptionElement
    opt.value = val
    opt.selected = state.freq === val
    freqSel.append(opt)
  }
  freqSel.addEventListener('change', () => { state.freq = freqSel.value as EventRecurrenceFreq })
  freqField.append(freqSel)
  body.append(freqField)

  const descField = make('label', 'ev-field')
  descField.append(make('span', 'ev-label', tr('Description', 'Description')))
  const descIn = make('textarea', 'ev-input ev-textarea') as HTMLTextAreaElement
  descIn.rows = 3
  descIn.maxLength = 1000
  descIn.placeholder = tr('Donne un peu plus de détails sur ton événement.', 'Tell people a little more about your event.')
  descIn.value = state.desc
  descIn.addEventListener('input', () => { state.desc = descIn.value })
  descField.append(descIn)
  body.append(descField)

  const foot = make('footer', 'ev-wiz-foot')
  const right = make('div', 'ev-wiz-foot-right')
  right.append(
    textButton('b b-soft b-sm', tr('Annuler', 'Cancel'), () => {
      state.view = 'list'
      state.editingEventId = null
      paintEventsModal()
    }),
    textButton('b b-main b-sm', tr('Suivant', 'Next'), () => {
      if (!state.title.trim()) {
        state.error = tr('Ajoute un sujet pour ton événement.', 'Please enter a topic for your event.')
        paintEventsModal()
        return
      }
      if (!draftStartEnd()) {
        state.error = tr('Date ou heure invalide.', 'Invalid date or time.')
        paintEventsModal()
        return
      }
      state.error = ''
      state.view = 'step3'
      paintEventsModal()
    }),
  )
  foot.append(
    textButton('b b-quiet b-sm', tr('Retour', 'Back'), () => {
      state.view = 'step1'
      paintEventsModal()
    }),
    right,
  )
  panel.append(body, foot)
  return panel
}

function renderStep3View(): HTMLElement {
  const panel = make('div', 'ev-panel ev-wizard')
  const body = make('div', 'ev-body')
  body.append(renderProgressSteps(3))
  body.append(renderCardPreview(draftEventPreview(), false, false))

  const note = make('div', 'ev-review-note')
  note.append(
    make('h4', '', tr('Voici un aperçu de ton événement.', "Here's a preview of your event.")),
    make('p', '', tr("Cet événement commencera automatiquement lorsqu'il sera l'heure.", 'This event will auto-start when it is time.')),
  )
  body.append(note)

  const foot = make('footer', 'ev-wiz-foot')
  const right = make('div', 'ev-wiz-foot-right')
  right.append(
    textButton('b b-soft b-sm', tr('Annuler', 'Cancel'), () => {
      state.view = 'list'
      state.editingEventId = null
      paintEventsModal()
    }),
    textButton(
      'b b-main b-sm',
      state.editingEventId ? tr('Enregistrer', 'Save') : tr('Créer un événement', 'Create event'),
      () => submitWizard(),
    ),
  )
  foot.append(
    textButton('b b-quiet b-sm', tr('Retour', 'Back'), () => {
      state.view = 'step2'
      paintEventsModal()
    }),
    right,
  )
  panel.append(body, foot)
  return panel
}

function renderShareView(): HTMLElement {
  const panel = make('div', 'ev-panel ev-wizard')
  const ev = state.shareEvent ?? draftEventPreview()
  const shareUrl = currentShareUrl(ev)
  const placeName = net.info?.name || 'Rooftop'
  const voiceCh = ev.locationKind === 'voice' && ev.channelId ? net.channels.find((c) => c.id === ev.channelId) : undefined
  const ctx = {
    placeName,
    placeSlug: spaceSlug(addresses.front, net.base) || undefined,
    channelName: voiceCh?.name,
    eventUrl: shareUrl,
  }

  const closeRow = make('div', 'ev-share-close')
  closeRow.append(glyphButton('b b-quiet b-icon b-sm', 'x', tr('Fermer', 'Close'), () => {
    state.view = 'list'
    paintEventsModal()
  }))

  const body = make('div', 'ev-body ev-share-body')
  const hero = make('div', 'ev-share-hero')
  hero.append(
    rooftopEmojiNode('✨', 'ev-share-spark'),
    rooftopRBadge('ev-share-r'),
    rooftopEmojiNode('✨', 'ev-share-spark'),
  )
  body.append(
    hero,
    make('h3', 'ev-share-title', tr('Tout est ok. Maintenant partage ton événement !', 'You are all set. Now share your event!')),
    make('p', 'ev-share-sub', tr('Copie le lien ci-dessous pour inviter les gens à participer à ton événement.', 'Copy the link below to invite people to your event.')),
  )

  const copyBox = make('div', 'ev-copy-row')
  const urlIn = make('input', 'ev-copy-input') as HTMLInputElement
  urlIn.type = 'text'
  urlIn.readOnly = true
  urlIn.value = shareUrl
  urlIn.addEventListener('focus', () => urlIn.select())
  copyBox.append(
    urlIn,
    textButton('b b-main b-sm', tr('Copier', 'Copy'), () => {
      void rooftop.copy(shareUrl)
      showNoticeToast(tr('Lien de l’événement copié.', 'Event link copied.'), 'info')
    }),
  )
  body.append(copyBox)

  // Personal calendar linking right at the end (always instant, zero OAuth/spinner)
  const calBox = make('div', 'ev-cal-box')
  calBox.append(make('span', 'ev-label', tr('Ajouter à ton agenda perso', 'Add to your personal calendar')))
  const calBtns = make('div', 'ev-cal-btns')
  calBtns.append(
    emojiButton('b b-soft b-sm ev-cal-btn', '📅', 'Google Agenda', () => { void rooftop.open(googleCalendarEventUrl(ev, ctx)) }),
    emojiButton('b b-soft b-sm ev-cal-btn', '📆', 'Outlook', () => { void rooftop.open(outlookCalendarEventUrl(ev, ctx)) }),
    emojiButton('b b-soft b-sm ev-cal-btn', '🗓️', tr('Apple / .ics', 'Apple / .ics'), () => downloadEventIcs(ev)),
  )
  if (state.calendarFeedUrl && state.calendarFeedUrl.base === net.base) {
    const feedUrl = state.calendarFeedUrl.url
    calBtns.append(
      emojiButton('b b-soft b-sm ev-cal-btn', '🔗', tr('Abonner mon agenda', 'Subscribe feed'), () => {
        void rooftop.open(webcalUrl(feedUrl))
      }),
    )
  }
  calBox.append(calBtns)
  body.append(calBox)

  panel.append(closeRow, body)
  return panel
}

export function paintEventsModal(): void {
  const host = $('#eventsmodal')
  if (!state.open || !online()) {
    host.hidden = true
    return
  }
  const canManage = canManageEvents()
  const panel = state.view === 'step1'
    ? renderStep1View()
    : state.view === 'step2'
      ? renderStep2View()
      : state.view === 'step3'
        ? renderStep3View()
        : state.view === 'share'
          ? renderShareView()
          : renderListView(canManage)

  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', tr('Événements', 'Events'))

  host.hidden = false
  host.replaceChildren(panel)
  host.onclick = (e) => {
    if (e.target === host) closeEventsModal()
  }
}

net.on((message) => {
  if (message.t === 'events') {
    if (state.pendingMatch) {
      const found = message.events.find(
        (e) => e.title === state.pendingMatch!.title && Math.abs(e.startAt - state.pendingMatch!.startAt) < 60_000,
      )
      if (found) {
        state.shareEvent = found
        state.pendingMatch = null
        if (state.open && state.view === 'share') paintEventsModal()
      }
    }
    if (state.open && state.view === 'list') paintEventsModal()
    paint()
    return
  }
  if (message.t === 'event_calendar') {
    state.calendarFeedUrl = { base: net.base, url: message.url }
    if (state.open && state.view === 'share') paintEventsModal()
    return
  }
  if (message.t === 'event_reminder') {
    const label = message.phase === 'invited'
      ? tr(`Invitation : ${message.event.title}`, `Invited: ${message.event.title}`)
      : message.phase === 'soon'
        ? tr(`Dans 15 min : ${message.event.title}`, `In 15 min: ${message.event.title}`)
        : tr(`Événement en cours : ${message.event.title}`, `Event live now: ${message.event.title}`)
    showNoticeToast(label, 'info')
  }
})

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.open && !menu.open) {
      e.stopPropagation()
      closeEventsModal()
    }
  })
}
