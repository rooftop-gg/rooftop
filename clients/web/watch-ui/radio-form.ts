/** Choosing a radio: the stations, or a stream's address. */

import {
  type Channel, cleanCustomRadioName, cleanRadioGenre, cleanRadioTitle, CUSTOM_RADIOS_MAX, type CustomRadio,
  findRadioPreset, parseRadioStreamUrl, parseWatchTarget, RADIO_PRESETS, visibleCustomRadios,
} from '../../../shared/protocol'
import { glyphButton, iconTextButton } from '../buttons'
import { el } from './helpers'
import type { WatchStageDeps } from './types'

const CUSTOM_RADIOS_KEY = 'rooftop.customRadios'

function loadCustomRadios(): CustomRadio[] {
  try {
    const raw = localStorage.getItem(CUSTOM_RADIOS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x): x is CustomRadio => Boolean(x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.url === 'string'))
      .slice(0, CUSTOM_RADIOS_MAX)
  } catch {
    return []
  }
}

function saveCustomRadios(list: CustomRadio[]): void {
  try {
    localStorage.setItem(CUSTOM_RADIOS_KEY, JSON.stringify(list.slice(0, CUSTOM_RADIOS_MAX)))
  } catch {}
}

/** What it uses of createWatchController. */
interface Uses {
  clearLocalJoin: (channelId: string) => void
  deps: WatchStageDeps
  markLocalStartJoin: (channelId: string) => void
  tearDownPlayer: () => void
  tr: (fr: string, en: string) => string
}

export function radioFormPart({
  clearLocalJoin, deps, markLocalStartJoin, tearDownPlayer, tr,
}: Uses) {
  function startRadioStation(room: Channel, url: string, presetId?: string, title?: string, genre?: string, onDone?: () => void): void {
    const valid = parseRadioStreamUrl(url)
    if (!valid) {
      deps.notify(tr('Lien HTTPS de flux radio invalide (MP3 / AAC / Ogg / Icecast requis).', 'Invalid HTTPS radio stream URL (MP3 / AAC / Ogg / Icecast required).'), 'warn')
      return
    }
    const preset = (presetId ? findRadioPreset(presetId) : undefined) ?? findRadioPreset(valid)
    const resolvedPresetId = preset && preset.url === valid ? preset.id : undefined
    const resolvedTitle = cleanRadioTitle(title, valid, resolvedPresetId)
    const resolvedGenre = cleanRadioGenre(genre, resolvedPresetId, valid)
    clearLocalJoin(room.id)
    tearDownPlayer()
    deps.sendRadio(room.id, {
      op: 'start',
      url: valid,
      ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
      title: resolvedTitle,
      ...(resolvedGenre ? { genre: resolvedGenre } : {}),
    })
    // Trigger browser audio playback synchronously inside the click gesture so autoplay never blocks.
    deps.onRadioListen(room, {
      url: valid,
      ...(resolvedPresetId ? { presetId: resolvedPresetId } : {}),
      title: resolvedTitle,
      ...(resolvedGenre ? { genre: resolvedGenre } : {}),
      by: '',
      hostOnly: room.radio ? room.radio.hostOnly : deps.isOpenHub(),
      startedAt: Date.now(),
    })
    onDone?.()
  }

  function buildRadioForm(room: Channel, onDone?: () => void): HTMLFormElement {
    const form = el('form', 'wt-form')
    const input = el('input', 'wt-input')
    input.type = 'url'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.placeholder = tr('Colle un flux radio HTTPS (Icecast, MP3, AAC, Ogg…)', 'Paste an HTTPS radio stream URL (Icecast, MP3, AAC, Ogg...)')
    const submit = el('button', 'b b-main b-sm', tr('Diffuser', 'Play radio'))
    submit.type = 'submit'
    form.append(input, submit)
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const raw = input.value.trim()
      if (!raw) return
      // Smart convenience: if user pastes a YouTube video or Twitch URL in the Radio box, route seamlessly to Watch Together
      const wtTarget = parseWatchTarget(raw)
      if (wtTarget) {
        deps.onRadioStopRoom(room.id)
        markLocalStartJoin(room.id)
        deps.sendWatch(room.id, {
          op: 'start',
          videoId: wtTarget.videoId,
          ...(wtTarget.provider === 'twitch' ? { provider: 'twitch', ...(wtTarget.kind ? { kind: wtTarget.kind } : {}) } : {}),
          ...(wtTarget.defaultTitle ? { title: wtTarget.defaultTitle } : {}),
          ...(wtTarget.live ? { live: true } : {}),
        })
        input.value = ''
        onDone?.()
        return
      }
      if (!parseRadioStreamUrl(raw)) {
        deps.notify(tr('Lien HTTPS public requis (flux Icecast, MP3, AAC ou Ogg).', 'Public HTTPS stream URL required (Icecast, MP3, AAC, or Ogg).'), 'warn')
        return
      }
      startRadioStation(room, raw, undefined, undefined, undefined, () => {
        input.value = ''
        onDone?.()
      })
    })
    return form
  }

  function buildRadioPresetsGrid(room: Channel, activeUrl: string | null, onDone?: () => void): HTMLElement {
    const grid = el('div', 'wt-radio-grid')
    for (const preset of RADIO_PRESETS) {
      const current = activeUrl === preset.url
      const card = el('button', `wt-radio-card${current ? ' active' : ''}`)
      card.type = 'button'
      const top = el('div', 'wt-rc-top')
      const ico = el('span', 'wt-rc-ico')
      if (preset.id === 'rooftop') {
        const mark = el('img')
        mark.src = 'assets/rooftop-mark.svg'
        mark.alt = ''
        mark.width = mark.height = 16
        ico.append(mark)
      } else {
        ico.innerHTML = deps.icon('music')
      }
      const name = el('b', 'wt-rc-name', tr(preset.labelFr, preset.labelEn))
      top.append(ico, name)
      const genre = el('small', 'wt-rc-genre', tr(preset.genreFr, preset.genreEn))
      card.append(top, genre)
      card.addEventListener('click', () => startRadioStation(room, preset.url, preset.id, preset.title, tr(preset.genreFr, preset.genreEn), onDone))
      if (preset.id === 'rooftop') {
        const row = el('div', 'wt-rooftop-station')
        const link = el('a', 'b b-soft b-sm', tr('Voir sur YouTube', 'Watch on YouTube'))
        link.href = 'https://rooftop.gg/app/live'
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        const external = el('span', 'wt-rc-ico')
        external.innerHTML = deps.icon('external-link')
        link.append(external)
        row.append(card, link)
        grid.append(row)
      } else {
        grid.append(card)
      }
    }
    return grid
  }

  function launchCustomUrl(room: Channel, raw: string, name: string, onDone?: () => void): boolean {
    const wtTarget = parseWatchTarget(raw)
    if (wtTarget) {
      deps.onRadioStopRoom(room.id)
      markLocalStartJoin(room.id)
      deps.sendWatch(room.id, {
        op: 'start',
        videoId: wtTarget.videoId,
        ...(wtTarget.provider === 'twitch' ? { provider: 'twitch', ...(wtTarget.kind ? { kind: wtTarget.kind } : {}) } : {}),
        title: name || wtTarget.defaultTitle || undefined,
        ...(wtTarget.live ? { live: true } : {}),
      })
      onDone?.()
      return true
    }
    const stream = parseRadioStreamUrl(raw)
    if (stream) {
      startRadioStation(room, stream, undefined, name, undefined, onDone)
      return true
    }
    return false
  }

  function buildCustomRadiosSection(room: Channel, activeUrl: string | null, onDone?: () => void): HTMLElement {
    const wrap = el('div', 'wt-custom-radios')
    let formOpen = false
    const serverKey = deps.activeServerKey?.() ?? ''

    const renderSection = (): void => {
      const all = loadCustomRadios()
      const visible = visibleCustomRadios(all, serverKey)
      const head = el('div', 'wt-custom-radio-head')
      head.append(el('small', 'wt-sec-lbl', tr('Mes radios personnalisées', 'My custom radios')))
      const toggleBtn = iconTextButton(`b b-sm ${formOpen ? 'b-quiet' : 'b-soft'}`, formOpen ? 'x' : 'plus', formOpen ? tr('Annuler', 'Cancel') : tr('Créer une radio', 'Create radio'), () => {
        formOpen = !formOpen
        renderSection()
      })
      head.append(toggleBtn)

      const children: HTMLElement[] = [head]
      if (formOpen) {
        const form = el('form', 'wt-custom-radio-form')
        const nameInput = el('input', 'wt-input')
        nameInput.type = 'text'
        nameInput.maxLength = 48
        nameInput.placeholder = tr('Nom (ex. Ma radio Lo-Fi)', 'Name (e.g. My Lo-Fi radio)')
        const urlInput = el('input', 'wt-input')
        urlInput.type = 'url'
        urlInput.autocomplete = 'off'
        urlInput.spellcheck = false
        urlInput.placeholder = tr('Vidéo YouTube, Twitch ou flux HTTPS…', 'YouTube video, Twitch, or HTTPS stream...')
        const scopeLabel = el('label', 'wt-custom-radio-scope')
        const scopeCb = el('input')
        scopeCb.type = 'checkbox'
        scopeCb.checked = true
        scopeLabel.append(
          scopeCb,
          el('span', '', tr('Disponible sur tous mes serveurs', 'Available on all my servers')),
        )
        const submitBtn = el('button', 'b b-main b-sm', tr('Créer et lancer', 'Save & play'))
        submitBtn.type = 'submit'
        const row = el('div', 'wt-custom-radio-foot')
        row.append(scopeLabel, submitBtn)
        form.append(nameInput, urlInput, row)
        form.addEventListener('submit', (e) => {
          e.preventDefault()
          const rawUrl = urlInput.value.trim()
          if (!rawUrl) return
          const isValid = Boolean(parseWatchTarget(rawUrl) || parseRadioStreamUrl(rawUrl))
          if (!isValid) {
            deps.notify(tr('Colle une vidéo YouTube, un lien Twitch ou un flux radio HTTPS valide.', 'Paste a valid YouTube video, Twitch link, or HTTPS radio stream.'), 'warn')
            return
          }
          const name = cleanCustomRadioName(nameInput.value, rawUrl)
          const item: CustomRadio = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Date.now()),
            name,
            url: rawUrl,
            allServers: scopeCb.checked,
            ...(scopeCb.checked || !serverKey ? {} : { serverKey }),
            createdAt: Date.now(),
          }
          const next = [item, ...loadCustomRadios().filter((x) => x.url !== rawUrl)].slice(0, CUSTOM_RADIOS_MAX)
          saveCustomRadios(next)
          formOpen = false
          renderSection()
          launchCustomUrl(room, item.url, item.name, onDone)
        })
        children.push(form)
      }

      if (visible.length > 0) {
        const grid = el('div', 'wt-radio-grid')
        for (const item of visible) {
          const current = activeUrl === item.url
          const cardWrap = el('div', `wt-custom-radio-card${current ? ' active' : ''}`)
          const playBtn = el('button', 'wt-custom-radio-play')
          playBtn.type = 'button'
          const top = el('div', 'wt-rc-top')
          const ico = el('span', 'wt-rc-ico')
          ico.innerHTML = deps.icon(parseRadioStreamUrl(item.url) ? 'music' : 'list')
          const title = el('b', 'wt-rc-name', item.name)
          top.append(ico, title)
          const scopeText = item.allServers ? tr('Tous mes serveurs', 'All my servers') : tr('Ce serveur', 'This server')
          playBtn.append(top, el('small', 'wt-rc-genre', scopeText))
          playBtn.addEventListener('click', () => {
            if (!launchCustomUrl(room, item.url, item.name, onDone)) {
              deps.notify(tr('Lien de radio personnalisée invalide.', 'Invalid custom radio URL.'), 'warn')
            }
          })
          const delBtn = glyphButton('b b-quiet b-icon b-sm wt-custom-radio-del', 'x', tr('Supprimer cette radio', 'Delete this radio'), (e) => {
            e.stopPropagation()
            saveCustomRadios(loadCustomRadios().filter((x) => x.id !== item.id))
            renderSection()
          })
          cardWrap.append(playBtn, delBtn)
          grid.append(cardWrap)
        }
        children.push(grid)
      }
      wrap.replaceChildren(...children)
    }

    renderSection()
    return wrap
  }

  return { buildCustomRadiosSection, buildRadioForm, buildRadioPresetsGrid }
}
