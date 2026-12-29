/**
 * Web & Mobile Ambiances engine:
 * - 4 built-in Rooftop DA scenes (Nuit, Crépuscule, Pluie, Matin) + Aucune + Custom image (auto-contrast).
 * - Single calibrated Intensity slider + 7 curated status-safe accents.
 * - Bounded custom wallpaper storage in IndexedDB (single overwriting record <= 2 MB, max 1920x1080).
 * - Everything is chosen in one place: Settings -> Appearance.
 */
import {
  AMBIANCE_ACCENTS,
  AMBIANCE_CUSTOM_MAX_BYTES,
  AMBIANCE_PRESETS,
  computeAmbianceCurve,
  DEFAULT_AMBIANCE,
  effectiveAmbianceLuma,
  findAmbianceAccent,
  findAmbiancePreset,
  fitCustomDimensions,
  measureMessageZoneLuminance,
  normalizeAmbiance,
  resolveTintRgb,
  type AmbianceAccentId,
  type AmbianceKind,
  type AmbianceSettings,
} from '../../../shared/ambiances'
import { textButton } from '../buttons'
import { play as sound } from '../runtime/sounds'
import { resolveTheme, type PaletteId } from '../themes'
import { kept, make, rooftop, THEME, themeChosen, applyTheme } from './core'
import { accountState, reportError, reportTelemetry, showNotice, tr } from './index'

export const AMBIANCE_KEY = 'rooftop.ambiance'
const IDB_NAME = 'rooftop-ambiance-v1'
const IDB_STORE = 'blobs'
const IDB_KEY = 'custom'

let customBlobUrl: string | null = null
let customHydrating: Promise<void> | null = null

export function ambianceChosen(): AmbianceSettings {
  const raw = kept.get(AMBIANCE_KEY)
  if (!raw) return DEFAULT_AMBIANCE
  try {
    return normalizeAmbiance(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    return DEFAULT_AMBIANCE
  }
}

function saveAmbiance(next: AmbianceSettings): void {
  const normalized = normalizeAmbiance(next)
  kept.set(AMBIANCE_KEY, JSON.stringify(normalized))
}

function openBlobDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'))
      return
    }
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'))
  })
}

async function idbGetCustomBlob(): Promise<Blob | null> {
  const db = await openBlobDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly')
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY)
    let result: Blob | null = null
    req.onsuccess = () => { result = req.result instanceof Blob ? req.result : null }
    req.onerror = () => reject(req.error ?? new Error('indexedDB read failed'))
    tx.oncomplete = () => { db.close(); resolve(result) }
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('indexedDB read failed')) }
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('indexedDB read aborted')) }
  })
}

async function idbPutCustomBlob(blob: Blob): Promise<void> {
  const db = await openBlobDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(blob, IDB_KEY)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('indexedDB write failed')) }
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('indexedDB write aborted')) }
  })
}

function setCustomUrl(blob: Blob | null): void {
  if (customBlobUrl) {
    URL.revokeObjectURL(customBlobUrl)
    customBlobUrl = null
  }
  if (blob) customBlobUrl = URL.createObjectURL(blob)
}

/** Load any previously imported custom wallpaper blob from IndexedDB on startup. */
export function hydrateCustomAmbiance(): Promise<void> {
  if (customHydrating) return customHydrating
  customHydrating = (async () => {
    const current = ambianceChosen()
    try {
      const blob = await idbGetCustomBlob()
      if (blob && blob.size > 0 && blob.size <= AMBIANCE_CUSTOM_MAX_BYTES) {
        setCustomUrl(blob)
        if (current.kind === 'custom') applyAmbiance()
        refreshAmbianceUIs()
      } else if (current.kind === 'custom') {
        // Stored custom blob disappeared (e.g. cleared browser data): fall back cleanly to none.
        saveAmbiance({ ...current, kind: 'none', customLuma: null })
        applyAmbiance()
        refreshAmbianceUIs()
      }
    } catch (err) {
      customHydrating = null
      if (current.kind === 'custom') {
        reportError('ambiance_image', `hydrate: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  })()
  return customHydrating
}

function resolveAmbianceUrl(asset: string): string {
  if (/^(?:blob:|data:|https?:|file:|\/)/i.test(asset)) return asset
  try {
    const baseEl = document.querySelector<HTMLBaseElement>('base[href]')
    if (baseEl?.href) return new URL(asset, baseEl.href).href
    const p = location.pathname
    const rootPath = p === '/app' || p.startsWith('/app/')
      ? '/app/'
      : /^https?:$/i.test(location.protocol)
        ? '/'
        : './'
    return new URL(asset, new URL(rootPath, location.href).href).href
  } catch {
    return asset
  }
}

function ensureBackdropDom(): HTMLElement | null {
  let host = document.getElementById('ambiancebg')
  if (!host) {
    const w = document.getElementById('win')
    if (!w) return null
    host = document.createElement('div')
    host.id = 'ambiancebg'
    host.setAttribute('aria-hidden', 'true')
    w.prepend(host)
  }
  if (!host.querySelector('img.amb-img')) {
    host.innerHTML = '<img class="amb-img" alt="" decoding="async"><div class="amb-veil"></div>'
  }
  return host
}

function clearAccentOverrides(root: HTMLElement): void {
  for (const prop of [
    '--accent', '--accent-soft', '--accent-ink', '--main-hover',
    '--btn-pri-top', '--btn-pri-bot', '--btn-pri-hover-top', '--btn-pri-hover-bot',
  ]) {
    root.style.removeProperty(prop)
  }
}

/** Apply active Ambiance CSS variables, background image, veil curve, and curated accent to <html>. */
export function applyAmbiance(): void {
  const root = document.documentElement
  const cfg = ambianceChosen()
  const prefersLight = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
  const resolved = resolveTheme(themeChosen(), prefersLight)
  const isLight = resolved.mode === 'light'

  // 1. Curated safe accent override (applies cleanly whether a wallpaper is active or not)
  const accentEntry = cfg.accent ? findAmbianceAccent(cfg.accent) : undefined
  if (accentEntry) {
    const tok = isLight ? accentEntry.light : accentEntry.dark
    root.style.setProperty('--accent', tok.accent)
    root.style.setProperty('--accent-soft', tok.soft)
    root.style.setProperty('--accent-ink', tok.ink)
    root.style.setProperty('--main-hover', tok.hover)
    root.style.setProperty('--btn-pri-top', tok.accent)
    root.style.setProperty('--btn-pri-bot', tok.hover)
    root.style.setProperty('--btn-pri-hover-top', tok.soft)
    root.style.setProperty('--btn-pri-hover-bot', tok.accent)
  } else {
    clearAccentOverrides(root)
  }

  // 2. Wallpaper + calibrated intensity/readability curve
  const preset = findAmbiancePreset(cfg.kind)
  const imgUrl = preset
    ? resolveAmbianceUrl(preset.asset)
    : cfg.kind === 'custom' && customBlobUrl
      ? customBlobUrl
      : ''

  if (!imgUrl) {
    delete root.dataset.ambiance
    root.style.removeProperty('--amb-img')
    const existing = document.querySelector<HTMLImageElement>('#ambiancebg img.amb-img')
    if (existing) existing.removeAttribute('src')
    return
  }

  const host = ensureBackdropDom()
  const imgEl = host?.querySelector<HTMLImageElement>('img.amb-img')
  if (imgEl && imgEl.getAttribute('src') !== imgUrl) imgEl.src = imgUrl
  const tint = resolveTintRgb(cfg.kind, resolved.id as PaletteId)
  const curve = computeAmbianceCurve(cfg.intensity, isLight, effectiveAmbianceLuma(cfg, isLight))

  root.dataset.ambiance = cfg.kind
  root.style.setProperty('--amb-img', `url("${imgUrl}")`)
  root.style.setProperty('--amb-tint-rgb', `${tint[0]}, ${tint[1]}, ${tint[2]}`)
  root.style.setProperty('--amb-blur', `${curve.blurPx}px`)
  root.style.setProperty('--amb-top-veil', String(curve.topVeil))
  root.style.setProperty('--amb-mid-veil', String(curve.midVeil))
  root.style.setProperty('--amb-bot-veil', String(curve.botVeil))
  root.style.setProperty('--amb-left-veil', String(curve.leftVeil))
  root.style.setProperty('--amb-panel-alpha', String(curve.panelAlpha))
  root.style.setProperty('--amb-rail-alpha', String(curve.railAlpha))
  root.style.setProperty('--amb-head-alpha', String(curve.headAlpha))
  root.style.setProperty('--amb-composer-alpha', String(curve.composerAlpha))
}

export function applyAccountAmbiance(rawKind?: string, rawAccent?: string): void {
  const prev = ambianceChosen()
  let next = prev
  let changed = false
  if (rawKind && prev.kind !== 'custom') {
    const preset = findAmbiancePreset(rawKind)
    if (preset && prev.kind !== preset.id) {
      next = { ...next, kind: preset.id, accent: null, customLuma: null }
      changed = true
    } else if (rawKind === 'none' && prev.kind !== 'none') {
      next = { ...next, kind: 'none', customLuma: null }
      changed = true
    }
  }
  if (rawAccent !== undefined) {
    const clean = rawAccent.trim().toLowerCase()
    const targetAccent: AmbianceAccentId | null =
      clean === 'none' || clean === 'auto' ? null : (findAmbianceAccent(clean)?.id ?? next.accent)
    if (next.accent !== targetAccent) {
      next = { ...next, accent: targetAccent }
      changed = true
    }
  }
  if (changed) {
    saveAmbiance(next)
    applyAmbiance()
    refreshAmbianceUIs()
  }
}

export function setAmbiancePreset(kind: AmbianceKind): void {
  const prev = ambianceChosen()
  const preset = findAmbiancePreset(kind)
  if (preset) {
    // One-click unified Ambiance: switches palette + wallpaper + resets accent to preset signature
    kept.set(THEME, preset.palette)
    saveAmbiance({ kind: preset.id, intensity: prev.intensity, accent: null, customLuma: null })
    applyTheme()
    if (accountState.account.signedIn) void rooftop.account.save({ prefs: { theme: preset.palette, ambiance: preset.id, accent: 'none' } })
    reportTelemetry('feat_ambiance', preset.id)
  } else if (kind === 'none') {
    saveAmbiance({ ...prev, kind: 'none', customLuma: null })
    applyAmbiance()
    if (accountState.account.signedIn) void rooftop.account.save({ prefs: { ambiance: 'none' } })
    reportTelemetry('feat_ambiance', 'none')
  } else if (kind === 'custom' && customBlobUrl) {
    saveAmbiance({ ...prev, kind: 'custom' })
    applyAmbiance()
    reportTelemetry('feat_ambiance', 'custom')
  }
  sound('tick')
  refreshAmbianceUIs()
}

export function setAmbianceIntensity(intensity: number, emitTelemetry = false): void {
  const prev = ambianceChosen()
  saveAmbiance({ ...prev, intensity })
  applyAmbiance()
  if (emitTelemetry) reportTelemetry('feat_ambiance', 'intensity')
}

export function setAmbianceAccent(accent: AmbianceAccentId | null): void {
  const prev = ambianceChosen()
  saveAmbiance({ ...prev, accent })
  applyAmbiance()
  if (accountState.account.signedIn) void rooftop.account.save({ prefs: { accent: accent ?? 'none' } })
  sound('tick')
  reportTelemetry('feat_ambiance', accent ? `accent_${accent}` : 'accent_auto')
  refreshAmbianceUIs()
}

/** Encode an imported user image down to <= 1920x1080 and <= 2 MB, measuring bottom-45% luminance for auto-contrast. */
export async function importCustomAmbianceFile(file: File): Promise<boolean> {
  const mime = (file.type || '').toLowerCase()
  if (!mime.startsWith('image/') || mime === 'image/svg+xml') {
    showNotice(tr('Format non pris en charge (PNG, JPG ou WebP uniquement).', 'Unsupported format (PNG, JPG, or WebP only).'))
    return false
  }
  try {
    const bmp = await createImageBitmap(file)
    try {
      const target = fitCustomDimensions(bmp.width, bmp.height)
      const canvas = Object.assign(document.createElement('canvas'), { width: target.width, height: target.height })
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('2d context unavailable')
      ctx.drawImage(bmp, 0, 0, target.width, target.height)

      // Measure bottom-45% luminance on a compact 64x36 sample canvas (fast, deterministic).
      const sample = Object.assign(document.createElement('canvas'), { width: 64, height: 36 })
      const sctx = sample.getContext('2d')
      let luma = 0.4
      if (sctx) {
        sctx.drawImage(bmp, 0, 0, 64, 36)
        const data = sctx.getImageData(0, 0, 64, 36).data
        luma = measureMessageZoneLuminance(data, 64, 36)
      }

      // Re-encode with bounded byte cap (<= 2 MB) stepping quality down if needed.
      let blob: Blob | null = null
      for (const fmt of ['image/webp', 'image/jpeg'] as const) {
        for (const q of [0.86, 0.76, 0.64, 0.50]) {
          const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, fmt, q))
          if (out && out.size > 0 && out.size <= AMBIANCE_CUSTOM_MAX_BYTES) {
            blob = out
            break
          }
        }
        if (blob) break
      }
      if (!blob) {
        showNotice(tr('Image trop lourde (2 Mo max après compression).', 'Image too large (2 MB max after compression).'))
        return false
      }

      await idbPutCustomBlob(blob)
      setCustomUrl(blob)
      const prev = ambianceChosen()
      saveAmbiance({ ...prev, kind: 'custom', customLuma: luma })
      applyAmbiance()
      sound('tick')
      reportTelemetry('feat_ambiance', 'custom')
      refreshAmbianceUIs()
      return true
    } finally {
      bmp.close()
    }
  } catch (err) {
    reportError('ambiance_image', `import: ${err instanceof Error ? err.message : String(err)}`)
    showNotice(tr("Impossible de charger cette image d'ambiance.", 'Could not load this ambiance image.'))
    return false
  }
}

function triggerCustomPicker(): void {
  const input = document.getElementById('ambiancefile') as HTMLInputElement | null
  if (!input) return
  input.value = ''
  input.onchange = () => {
    const file = input.files?.[0]
    if (file) void importCustomAmbianceFile(file)
  }
  input.click()
}

function presetLabel(id: string): string {
  switch (id) {
    case 'nuit': return tr('Nuit', 'Night')
    case 'crepuscule': return tr('Crépuscule', 'Dusk')
    case 'pluie': return tr('Pluie', 'Rain')
    case 'matin': return tr('Matin', 'Morning')
    default: return id
  }
}

/** The Ambiances controls of Settings -> Appearance. */
export function buildAmbiancesPanel(): HTMLElement {
  const cfg = ambianceChosen()
  const prefersLight = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
  const isLight = resolveTheme(themeChosen(), prefersLight).mode === 'light'

  const panel = make('div', 'amb-panel')

  // 3x2 tile grid: Aucune, Nuit, Crépuscule, Pluie, Matin, + Image
  const grid = make('div', 'amb-grid')
  grid.setAttribute('role', 'radiogroup')
  grid.setAttribute('aria-label', tr('Ambiances', 'Ambiances'))

  const noneTile = make('button', `amb-tile is-none${cfg.kind === 'none' ? ' on' : ''}`)
  noneTile.type = 'button'
  noneTile.dataset.ambianceTile = 'none'
  noneTile.setAttribute('role', 'radio')
  noneTile.setAttribute('aria-checked', String(cfg.kind === 'none'))
  noneTile.append(make('span', 'amb-tile-lbl', tr('Aucune', 'None')))
  noneTile.addEventListener('click', () => setAmbiancePreset('none'))
  grid.append(noneTile)

  for (const preset of AMBIANCE_PRESETS) {
    const active = cfg.kind === preset.id
    const tile = make('button', `amb-tile has-img${preset.mode === 'light' ? ' is-light-tile' : ''}${active ? ' on' : ''}`)
    tile.type = 'button'
    tile.dataset.ambianceTile = preset.id
    tile.setAttribute('role', 'radio')
    tile.setAttribute('aria-checked', String(active))
    const img = make('img', 'amb-tile-img')
    img.src = resolveAmbianceUrl(preset.asset)
    img.alt = ''
    img.loading = 'lazy'
    tile.append(img, make('span', 'amb-tile-lbl', presetLabel(preset.id)))
    tile.addEventListener('click', () => setAmbiancePreset(preset.id))
    grid.append(tile)
  }

  const hasCustom = !!customBlobUrl
  const customActive = cfg.kind === 'custom' && hasCustom
  const customTile = make('button', `amb-tile is-upload${hasCustom ? ' has-img' : ''}${customActive ? ' on' : ''}`)
  customTile.type = 'button'
  customTile.dataset.ambianceTile = 'custom'
  customTile.setAttribute('role', 'radio')
  customTile.setAttribute('aria-checked', String(customActive))
  if (hasCustom && customBlobUrl) {
    const img = make('img', 'amb-tile-img')
    img.src = customBlobUrl
    img.alt = ''
    customTile.append(img)
  }
  customTile.append(
    make('span', 'amb-tile-lbl', hasCustom ? tr('Image perso', 'Custom') : tr('+ Image', '+ Image')),
    make('small', '', tr('contraste auto', 'auto contrast')),
  )
  customTile.addEventListener('click', () => {
    if (hasCustom && cfg.kind !== 'custom') setAmbiancePreset('custom')
    else triggerCustomPicker()
  })
  grid.append(customTile)
  panel.append(grid)

  // Single calibrated Intensity slider (shown when a wallpaper is actually active)
  if (cfg.kind !== 'none' && (cfg.kind !== 'custom' || hasCustom)) {
    const intSec = make('div', 'amb-sec')
    const row = make('div', 'amb-row')
    const valEl = make('b', '', `${cfg.intensity} %`)
    row.append(make('span', '', tr('Intensité du fond', 'Backdrop intensity')), valEl)
    const range = make('input', 'amb-range')
    range.type = 'range'
    range.min = '0'
    range.max = '100'
    range.step = '5'
    range.value = String(cfg.intensity)
    range.setAttribute('aria-label', tr('Intensité du fond', 'Backdrop intensity'))
    range.addEventListener('input', () => {
      const v = Number(range.value)
      valEl.textContent = `${v} %`
      setAmbianceIntensity(v, false)
    })
    range.addEventListener('change', () => {
      setAmbianceIntensity(Number(range.value), true)
    })
    intSec.append(row, range)
    panel.append(intSec)
  }

  // Curated status-safe accents
  const accSec = make('div', 'amb-sec')
  const accRow = make('div', 'amb-row')
  accRow.append(make('span', '', tr('Accent', 'Accent')), make('small', '', tr('calibré sur la palette', 'matched to palette')))
  const dots = make('div', 'amb-accents')

  const autoDot = make('button', `amb-dot amb-dot-auto${cfg.accent === null ? ' on' : ''}`)
  autoDot.type = 'button'
  autoDot.title = tr('Accent de la palette', 'Palette default')
  autoDot.setAttribute('aria-label', tr('Accent de la palette', 'Palette default'))
  autoDot.setAttribute('aria-pressed', String(cfg.accent === null))
  autoDot.addEventListener('click', () => setAmbianceAccent(null))
  dots.append(autoDot)

  for (const entry of AMBIANCE_ACCENTS) {
    const on = cfg.accent === entry.id
    const tok = isLight ? entry.light : entry.dark
    const dot = make('button', `amb-dot${on ? ' on' : ''}`)
    dot.type = 'button'
    dot.dataset.ambianceAccent = entry.id
    dot.style.background = tok.accent
    dot.title = entry.id
    dot.setAttribute('aria-label', entry.id)
    dot.setAttribute('aria-pressed', String(on))
    dot.addEventListener('click', () => setAmbianceAccent(entry.id))
    dots.append(dot)
  }
  accSec.append(accRow, dots)
  panel.append(accSec)

  // Footer actions
  const foot = make('div', 'amb-foot')
  foot.append(make('span', 'amb-hint', tr('Palette + fond + accent en 1 clic', 'Palette + scene + accent in 1 click')))
  if (hasCustom) foot.append(textButton('b b-soft b-sm', tr('Changer l’image', 'Change image'), triggerCustomPicker))
  panel.append(foot)
  return panel
}

export function refreshAmbianceUIs(): void {
  // The card of Settings -> Appearance, when it is on screen
  const slot = document.getElementById('amb-settings-slot')
  if (slot) {
    slot.textContent = ''
    slot.append(buildAmbiancesPanel())
  }
  // Sync palette swatch active highlight when a preset changed the palette
  const activeChoice = themeChosen()
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#settings .theme-swatch')) {
    const active = btn.dataset.themeChoice === activeChoice
    btn.classList.toggle('on', active)
    btn.setAttribute('aria-pressed', String(active))
  }
}
