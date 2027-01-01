/**
 * Full-pane public server directory (`#discoverpanel`), Rooftop's IRC `/list`.
 * Mounted beside `#lootpanel`, opened from the left rail button right above Crates.
 */
import { discoverFilterAndSort, type DiscoverSort } from '../../shared/spaces'
import { directoryDescription } from './directory-description'
import { el } from './element'
import { icon } from './icons'
import { glyphButton, textButton } from './buttons'
import { fetchWithTimeout } from './app/spaces/create-space-error'
import type { PublicPlace } from './app/spaces/directory'

export interface DiscoverUiDeps {
  tr: (fr: string, en: string) => string
  front: () => string
  mine: () => ReadonlySet<string>
  hubLeft: () => boolean
  hubUrl: () => string
  tile: (name: string) => HTMLElement
  onOpenPlace: (place: PublicPlace) => void
  canLeave: (slug: string) => boolean
  /** The « … » of a server one is in: leaving it. */
  onMore: (slug: string, from: HTMLElement) => void
  onRejoinHub: () => void
  onCreateServer: () => void
  onTelemetry?: (action: string) => void
  onChange: () => void
}

export interface DiscoverPanel {
  open(): void
  close(): void
  reset(): void
  isOpen(): boolean
  paint(): void
  refresh(): void
}

export function createDiscoverPanel(host: HTMLElement, deps: DiscoverUiDeps): DiscoverPanel {
  let opened = false
  let places: PublicPlace[] | null = null
  let known: PublicPlace[] | null = null
  let failed = false
  let loading = false
  let query = ''
  let sort: DiscoverSort = 'active'
  let activeTag: string | null = null
  let asked = 0
  let debounceTimer = 0
  let mounted = false
  let dynamicSig = ''
  let savedScrollTop = 0

  // Persistent DOM nodes so typing in the search bar never loses focus or cursor position.
  let titleEl!: HTMLElement
  let subEl!: HTMLElement
  let refreshBtn!: HTMLButtonElement
  let createBtn!: HTMLButtonElement
  let searchInput!: HTMLInputElement
  let searchClearBtn!: HTMLButtonElement
  let sortRow!: HTMLElement
  let tagsRow!: HTMLElement
  let listBox!: HTMLElement

  const fetchPlaces = async (q: string): Promise<void> => {
    const mark = ++asked
    failed = false
    loading = true
    renderDynamic()
    const front = deps.front().replace(/\/$/, '')
    if (!front) {
      failed = true
      loading = false
      renderDynamic()
      return
    }
    const url = `${front}/api/places${q ? `?q=${encodeURIComponent(q)}` : ''}`
    const found = await fetchWithTimeout(url, {}, 8000)
      .then((r) => (r.ok ? r.json() as Promise<{ places?: PublicPlace[] }> : null))
      .then((d) => d?.places ?? null)
      .catch(() => null)
    if (mark !== asked) return
    loading = false
    failed = found === null
    if (found) {
      places = found
      if (!q) known = found
    }
    renderDynamic()
  }

  const mount = (): void => {
    if (mounted) return
    mounted = true
    host.addEventListener('scroll', () => {
      if (opened && !host.hidden && host.clientHeight > 0) savedScrollTop = host.scrollTop
    }, { passive: true })
    host.replaceChildren()
    const wrap = el('div', 'dp-wrap')

    // Header
    const head = el('header', 'dp-head')
    const headLeft = el('div', 'dp-head-titles')
    const titleRow = el('div', 'dp-title-row')
    titleEl = el('h1', 'dp-title', '')
    titleRow.append(titleEl)
    subEl = el('p', 'dp-sub', '')
    headLeft.append(titleRow, subEl)

    const headActions = el('div', 'dp-head-actions')
    refreshBtn = el('button', 'b b-soft dp-refresh') as HTMLButtonElement
    refreshBtn.type = 'button'
    refreshBtn.addEventListener('click', () => { void fetchPlaces(query.trim()) })

    createBtn = el('button', 'b b-main dp-create') as HTMLButtonElement
    createBtn.type = 'button'
    createBtn.addEventListener('click', () => deps.onCreateServer())

    headActions.append(refreshBtn, createBtn)
    head.append(headLeft, headActions)

    // Toolbar: search + sort pills
    const toolbar = el('div', 'dp-toolbar')
    const searchWrap = el('label', 'dp-search')
    const searchIcon = el('span', 'dp-search-ico')
    searchIcon.innerHTML = icon('search')
    searchInput = el('input', 'dp-search-input') as HTMLInputElement
    searchInput.id = 'dp-search'
    searchInput.type = 'search'
    searchInput.autocomplete = 'off'
    searchInput.addEventListener('input', () => {
      query = searchInput.value
      clearTimeout(debounceTimer)
      renderDynamic()
      debounceTimer = window.setTimeout(() => { void fetchPlaces(query.trim()) }, 220)
    })
    searchInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        clearTimeout(debounceTimer)
        void fetchPlaces(query.trim())
      } else if (ev.key === 'Escape' && query.trim()) {
        ev.preventDefault()
        ev.stopPropagation()
        query = ''
        searchInput.value = ''
        clearTimeout(debounceTimer)
        void fetchPlaces('')
      }
    })
    searchClearBtn = el('button', 'dp-search-clear') as HTMLButtonElement
    searchClearBtn.type = 'button'
    searchClearBtn.innerHTML = icon('x')
    searchClearBtn.hidden = true
    searchClearBtn.addEventListener('click', (ev) => {
      ev.preventDefault()
      query = ''
      searchInput.value = ''
      clearTimeout(debounceTimer)
      void fetchPlaces('')
      searchInput.focus({ preventScroll: true })
    })
    searchWrap.append(searchIcon, searchInput, searchClearBtn)

    sortRow = el('div', 'dp-sorts')
    sortRow.setAttribute('role', 'tablist')
    toolbar.append(searchWrap, sortRow)

    tagsRow = el('div', 'dp-tags')
    tagsRow.hidden = true

    listBox = el('div', 'dp-list')
    listBox.setAttribute('role', 'list')

    wrap.append(head, toolbar, tagsRow, listBox)
    host.append(wrap)
  }

  const buildRow = (p: PublicPlace, joined: boolean): HTMLElement => {
    const { tr } = deps
    const isHub = p.slug === 'hub'
    const row = el('div', 'dp-row')
    row.setAttribute('role', 'listitem')
    row.dataset.slug = p.slug

    let picture: HTMLElement = deps.tile(p.name)
    picture.classList.add('dp-ico')
    const src = isHub && !p.icon
      ? new URL('assets/rooftop-mark.svg', document.baseURI).href
      : p.icon && /^[a-zA-Z0-9_-]+$/.test(p.icon)
        ? `${p.address.replace(/\/$/, '')}/files/${p.icon}`
        : ''
    if (src) {
      const img = document.createElement('img')
      img.className = 'dp-ico'
      img.alt = ''
      img.draggable = false
      const fallback = picture
      img.addEventListener('error', () => img.replaceWith(fallback))
      img.src = src
      picture = img
    }

    const info = el('div', 'dp-info')
    const nameLine = el('div', 'dp-name-line')
    nameLine.append(el('b', 'dp-name', p.name))
    if (isHub) nameLine.append(el('span', 'dp-badge dp-badge-official', tr('Officiel', 'Official')))
    for (const rawTag of (p.tags ?? []).slice(0, 3)) {
      const clean = rawTag.trim()
      if (clean) nameLine.append(el('span', 'dp-badge dp-badge-tag', `#${clean}`))
    }
    info.append(nameLine)
    const about = (p.about ?? '').trim()
    if (about) {
      const description = el('p', 'dp-about')
      description.append(directoryDescription(about))
      description.title = description.textContent ?? ''
      info.append(description)
    }

    const stats = el('div', 'dp-stats')
    const voiceCount = p.voice ?? 0
    if (voiceCount > 0) {
      const v = el('span', 'dp-stat dp-stat-voice')
      v.innerHTML = `${icon('volume-2')}<span>${voiceCount} ${tr('en vocal', 'in voice')}</span>`
      stats.append(v)
    }
    if (p.members > 0 || p.online > 0) {
      const on = el('span', `dp-stat dp-stat-online${p.online > 0 ? ' is-live' : ''}`)
      on.append(el('span', 'dp-dot'), el('span', '', `${p.online} ${tr('en ligne', 'online')}`))
      const mem = el('span', 'dp-stat dp-stat-members', `${p.members} ${p.members === 1 ? tr('membre', 'member') : tr('membres', 'members')}`)
      stats.append(on, mem)
    }

    const label = joined ? tr('Ouvrir', 'Open') : tr('Rejoindre', 'Join')
    const go = (): void => {
      if (isHub && deps.hubLeft()) deps.onRejoinHub()
      else deps.onOpenPlace(p)
    }
    const btn = textButton(`b dp-act ${joined ? 'b-soft' : 'b-main'}`, label, go)
    btn.setAttribute('aria-label', `${label} : ${p.name}`)

    row.append(picture, info, stats, btn)
    if (joined && deps.canLeave(p.slug)) {
      const more = glyphButton('b b-quiet b-icon dp-more', 'more', `${tr('Plus', 'More')} : ${p.name}`)
      // A click that goes on to the page closes the menu it opens.
      more.addEventListener('click', (ev) => { ev.stopPropagation(); deps.onMore(p.slug, more) })
      more.setAttribute('aria-haspopup', 'menu')
      row.append(more)
    }
    return row
  }

  const renderDynamic = (): void => {
    if (!mounted || !opened) return
    const { tr } = deps
    const mine = deps.mine()
    const hubLeft = deps.hubLeft()
    const isJoined = (slug: string): boolean => (slug === 'hub' ? !hubLeft : mine.has(slug))

    const list = places ?? []
    const sig = JSON.stringify([
      tr('fr', 'en'),
      hubLeft,
      [...mine].sort(),
      query,
      sort,
      activeTag ?? '',
      loading,
      failed,
      places === null,
      list.map((p) => `${p.slug}:${p.name}:${p.online}:${p.members}:${p.voice ?? 0}:${p.icon ?? ''}:${p.about ?? ''}:${(p.tags ?? []).join(',')}`),
    ])
    if (sig === dynamicSig) return
    dynamicSig = sig
    const prevScroll = host.clientHeight > 0 ? host.scrollTop : savedScrollTop

    titleEl.textContent = tr('Découvrir', 'Discover')
    searchInput.placeholder = tr('Rechercher un serveur', 'Search servers')
    searchInput.setAttribute('aria-label', searchInput.placeholder)
    searchClearBtn.hidden = !query.trim()
    searchClearBtn.setAttribute('aria-label', tr('Effacer les filtres', 'Clear filters'))

    refreshBtn.innerHTML = `${icon('refresh-cw')}<span>${tr('Actualiser', 'Refresh')}</span>`
    refreshBtn.disabled = loading
    createBtn.innerHTML = `${icon('plus')}<span>${tr('Créer un serveur', 'Create a server')}</span>`

    const res = discoverFilterAndSort(list, { query, sort, tag: activeTag })
    const waiting = places === null && !failed

    if (waiting) {
      subEl.textContent = tr('Chargement…', 'Loading…')
    } else {
      const parts = [
        `${res.totalServers} ${res.totalServers === 1 ? tr('serveur public', 'public server') : tr('serveurs publics', 'public servers')}`,
      ]
      if (res.totalOnline > 0) parts.push(`${res.totalOnline} ${tr('en ligne', 'online')}`)
      if (res.totalVoice > 0) parts.push(`${res.totalVoice} ${tr('en vocal', 'in voice')}`)
      subEl.textContent = parts.join(' · ')
    }

    // Sort tabs
    sortRow.replaceChildren()
    const sortDefs: [DiscoverSort, string][] = [
      ['active', tr('Actifs', 'Active')],
      ['voice', res.totalVoice > 0 ? `${tr('En vocal', 'In voice')} (${res.totalVoice})` : tr('En vocal', 'In voice')],
      ['popular', tr('Populaires', 'Popular')],
    ]
    for (const [key, lbl] of sortDefs) {
      const btn = el('button', `dp-sort${sort === key ? ' on' : ''}`, lbl) as HTMLButtonElement
      btn.type = 'button'
      btn.dataset.sort = key
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(sort === key))
      btn.addEventListener('click', () => {
        sort = key
        renderDynamic()
      })
      sortRow.append(btn)
    }

    // Dynamic tags row
    if (res.tags.length > 0) {
      tagsRow.hidden = false
      tagsRow.replaceChildren()
      const allBtn = el('button', `dp-tag${activeTag === null ? ' on' : ''}`, tr('Tous les tags', 'All tags')) as HTMLButtonElement
      allBtn.type = 'button'
      allBtn.addEventListener('click', () => { activeTag = null; renderDynamic() })
      tagsRow.append(allBtn)
      for (const tag of res.tags) {
        const on = activeTag !== null && activeTag.toLowerCase() === tag.toLowerCase()
        const b = el('button', `dp-tag${on ? ' on' : ''}`, `#${tag}`) as HTMLButtonElement
        b.type = 'button'
        b.addEventListener('click', () => { activeTag = on ? null : tag; renderDynamic() })
        tagsRow.append(b)
      }
    } else {
      tagsRow.hidden = true
      tagsRow.replaceChildren()
    }

    // Rows / empty / error / loading
    // Drawn again at each paint of the app: the button the keyboard is on keeps it.
    const on = document.activeElement
    const onSlug = on && listBox.contains(on) ? on.closest<HTMLElement>('.dp-row')?.dataset.slug : undefined
    const onMore = !!on?.classList.contains('dp-more')
    listBox.replaceChildren()
    for (const p of res.rows) {
      const row = buildRow(p, isJoined(p.slug))
      listBox.append(row)
      if (p.slug === onSlug) (onMore && row.querySelector<HTMLElement>('.dp-more') || row.querySelector<HTMLElement>('.dp-act'))?.focus({ preventScroll: true })
    }
    if (failed && res.rows.length === 0) {
      const box = el('div', 'dp-empty')
      box.append(
        el('p', '', tr("La liste ne s'est pas chargée.", 'The list did not load.')),
        textButton('b b-soft', tr('Réessayer', 'Retry'), () => { void fetchPlaces(query.trim()) }),
      )
      listBox.append(box)
    } else if (waiting) {
      const box = el('div', 'dp-empty')
      box.append(el('p', '', tr('Chargement…', 'Loading…')))
      listBox.append(box)
    } else if (res.rows.length === 0) {
      const hasFilters = !!query.trim() || sort !== 'active' || activeTag !== null
      const msg = sort === 'voice' && !query.trim() && !activeTag
        ? tr("Aucun serveur en vocal pour l'instant.", 'No server currently in voice.')
        : tr('Aucun serveur public trouvé.', 'No public server found.')
      const box = el('div', 'dp-empty')
      box.append(el('p', '', msg))
      if (hasFilters) {
        box.append(textButton('b b-soft', tr('Effacer les filtres', 'Clear filters'), () => {
          query = ''
          searchInput.value = ''
          sort = 'active'
          activeTag = null
          clearTimeout(debounceTimer)
          void fetchPlaces('')
        }))
      }
      listBox.append(box)
    }
    if (host.clientHeight > 0 && prevScroll > 0) {
      host.scrollTop = Math.min(prevScroll, Math.max(0, host.scrollHeight - host.clientHeight))
      savedScrollTop = host.scrollTop
    }
  }

  return {
    open() {
      const entering = !opened
      opened = true
      host.hidden = false
      mount()
      if (places === null && known !== null) places = known
      renderDynamic()
      if (entering) {
        host.scrollTop = savedScrollTop > 0
          ? Math.min(savedScrollTop, Math.max(0, host.scrollHeight - host.clientHeight))
          : 0
        deps.onTelemetry?.('discover_open')
        void fetchPlaces(query.trim())
      }
      deps.onChange()
    },
    close() {
      if (!opened) return
      if (!host.hidden && host.clientHeight > 0) savedScrollTop = host.scrollTop
      opened = false
      host.hidden = true
    },
    reset() {
      opened = false
      host.hidden = true
      clearTimeout(debounceTimer)
      query = ''
      sort = 'active'
      activeTag = null
      places = null
      known = null
      failed = false
      loading = false
      dynamicSig = ''
      savedScrollTop = 0
      asked += 1
      if (mounted) searchInput.value = ''
    },
    isOpen() {
      return opened
    },
    paint() {
      host.hidden = !opened
      if (!opened) return
      mount()
      renderDynamic()
    },
    refresh() {
      void fetchPlaces(query.trim())
    },
  }
}
