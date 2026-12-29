/** Settings: themes, font size and preferences. */
import { play as sound } from '../../runtime/sounds'
import { icon } from '../../icons'
import { defaultTranslateTarget, TRANSLATE_LANGS, normalizeTranslateLang } from '../../../../shared/translate'
import { t, lang, locale, LOCALES, setLang } from '../../words'
import { type ThemeChoice, THEME_LIST, findTheme, DEFAULT_DARK_PALETTE, DEFAULT_LIGHT_PALETTE } from '../../themes'
import {
  applyFontSize, applyTheme, FONT_SIZE, FONT_SIZES, fontSizeChosen, type FontSizePx, kept, make, net, rooftop,
  THEME, themeChosen,
} from '../core'
import '../shell'
import {
  accountState, buildAmbiancesPanel, card, home, inboxState, kw, online, paintLines, paintSettings, recordRecentTranslateLang, refreshAmbianceUIs, reportTelemetry, setRow,
  setTranslateEnabled, switchRow, tr, TRANSLATE_TARGET_KEY, translateEnabledByUser, translateFailedAuto,
  translateServerSupported, translateState,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const lookState = {} as {
  pushTestBusy: boolean
  pushTestStatus: { ok: boolean; text: string } | null
}

function themeSwatches(): HTMLElement {
  const group = make('div', 'theme-swatches')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', t.theme)
  const current = themeChosen()
  const buttons: HTMLButtonElement[] = []

  const addOption = (choice: ThemeChoice, label: string, bg: string, accent: string, isSystem = false): void => {
    const btn = make('button', 'b b-soft theme-swatch')
    btn.type = 'button'
    btn.dataset.themeChoice = choice
    if (isSystem) btn.classList.add('is-system')
    const on = choice === current
    btn.classList.toggle('on', on)
    btn.setAttribute('aria-pressed', String(on))

    const dot = make('i', 'swatch-dot')
    dot.setAttribute('aria-hidden', 'true')
    dot.style.setProperty('--swatch-bg', bg)
    dot.style.setProperty('--swatch-accent', accent)

    const name = make('span', 'swatch-name', label)
    btn.append(dot, name)
    btn.addEventListener('click', () => {
      kept.set(THEME, choice)
      applyTheme()
      refreshAmbianceUIs()
      if (accountState.account.signedIn) void rooftop.account.save({ prefs: { theme: choice } })
      reportTelemetry('feat_theme', choice)
      sound('tick')
      for (const other of buttons) {
        const active = other === btn
        other.classList.toggle('on', active)
        other.setAttribute('aria-pressed', String(active))
      }
    })
    buttons.push(btn)
    group.append(btn)
  }

  for (const theme of THEME_LIST) {
    addOption(theme.id, t[theme.labelKey], theme.swatch.bg, theme.swatch.accent)
  }
  const systemDark = findTheme(DEFAULT_DARK_PALETTE)?.swatch.bg ?? THEME_LIST[0].swatch.bg
  const systemLight = findTheme(DEFAULT_LIGHT_PALETTE)?.swatch.bg ?? THEME_LIST[0].swatch.bg
  addOption('system', t.themeSystem, systemDark, systemLight, true)
  return group
}

lookState.pushTestBusy = false
lookState.pushTestStatus = null
home.onPushTested((res) => {
  lookState.pushTestBusy = false
  if (res.sent > 0) lookState.pushTestStatus = { ok: true, text: t.pushTestOk(res.sent) }
  else if (res.count === 0) lookState.pushTestStatus = { ok: false, text: t.pushPhoneNone }
  else lookState.pushTestStatus = { ok: false, text: t.pushTestFail(res.detail || 'unreachable') }
  if (inboxState.tab === 'settings') paintSettings()
})

function fontSizeControl(): HTMLElement {
  const wrap = make('div', 'fs-wrap')
  const labels: Record<FontSizePx, string> = {
    12: t.fontSizeCompact,
    14: t.fontSizeStandard,
    16: t.fontSizeComfort,
    18: t.fontSizeLarge,
    20: t.fontSizeXLarge,
  }
  const render = (): void => {
    wrap.textContent = ''
    const cur = fontSizeChosen()
    const head = make('div', 'fs-head')
    const badge = make('span', 'fs-badge', `${cur} px · ${labels[cur]}`)
    head.append(badge)
    if (cur !== 14) {
      const reset = make('button', 'b b-soft b-sm fs-reset', t.fontSizeReset)
      reset.type = 'button'
      reset.onclick = () => {
        kept.set(FONT_SIZE, '14')
        applyFontSize(14)
        if (accountState.account.signedIn) void rooftop.account.save({ prefs: { fontSize: 14 } })
        reportTelemetry('ux_font_size_changed', '14')
        render()
      }
      head.append(reset)
    }

    const preview = make('div', 'fs-preview')
    const av = make('div', 'fs-preview-av', 'A')
    const body = make('div', 'fs-preview-body')
    const meta = make('div', 'fs-preview-meta')
    meta.append(make('b', '', 'Alex'), make('span', '', '18:42'))
    const msg = make('p', 'fs-preview-msg')
    msg.style.fontSize = `${cur}px`
    msg.style.lineHeight = `${Math.round(cur * 1.43)}px`
    msg.append(document.createTextNode(`${t.fontSizePreview} `), make('span', 'at', '@Sam'))
    body.append(meta, msg)
    preview.append(av, body)

    const scale = make('div', 'fs-scale')
    scale.setAttribute('role', 'radiogroup')
    scale.setAttribute('aria-label', t.fontSize)
    scale.append(make('span', 'fs-aa fs-aa-sm', 'Aa'))
    const steps = make('div', 'fs-steps')
    for (const sz of FONT_SIZES) {
      const btn = make('button', 'fs-step', `${sz}`)
      btn.type = 'button'
      btn.setAttribute('role', 'radio')
      btn.setAttribute('aria-checked', String(sz === cur))
      btn.classList.toggle('on', sz === cur)
      btn.title = `${sz} px · ${labels[sz]}`
      btn.onclick = () => {
        if (sz === cur) return
        kept.set(FONT_SIZE, String(sz))
        applyFontSize(sz)
        if (accountState.account.signedIn) void rooftop.account.save({ prefs: { fontSize: sz } })
        reportTelemetry('ux_font_size_changed', String(sz))
        render()
      }
      steps.append(btn)
    }
    scale.append(steps, make('span', 'fs-aa fs-aa-lg', 'Aa'))

    wrap.append(head, preview, scale)
  }
  render()
  return wrap
}

export function prefsCards(again: () => void): HTMLElement[] {
  const withRowIcon = (row: HTMLElement, glyph: string, label: string): HTMLElement => {
    const b = row.querySelector<HTMLElement>('.what b')
    if (b) {
      b.classList.add('srow-lbl-ico')
      b.innerHTML = `${icon(glyph)}<span></span>`
      b.lastElementChild!.textContent = label
    }
    return row
  }
  const themeRow = kw(withRowIcon(setRow(t.theme, '', themeSwatches()), 'palette', t.theme), 'theme sombre clair dark light couleur color apparence palette')
  themeRow.classList.add('srow-theme')
  const fontRow = kw(withRowIcon(setRow(t.fontSize, '', fontSizeControl()), 'sliders', t.fontSize), 'police font taille texte text size zoom grand petit')
  fontRow.classList.add('srow-theme', 'srow-fontsize')
  // A list rather than buttons: there are more languages than fit in a row, and more to come.
  const langs = make('select', 'sselect') as HTMLSelectElement
  langs.id = 'set-lang'
  const appLang = tr("Langue de l'appli", 'App language')
  langs.setAttribute('aria-label', appLang)
  for (const { code, name } of LOCALES) {
    const opt = document.createElement('option')
    opt.value = code
    opt.textContent = name
    opt.lang = code
    opt.dataset.lang = code
    langs.append(opt)
  }
  langs.value = locale
  langs.addEventListener('change', () => {
    const one = LOCALES.find((l) => l.code === langs.value)?.code
    if (!one || one === locale) return
    void rooftop.account.save({ lang: one })
    try { if (online()) sessionStorage.setItem('rooftop.back', net.base) } catch { /* the list, then */ }
    setLang(one)
  })
  const langRow = kw(withRowIcon(setRow(appLang, '', langs), 'globe', appLang), 'langue language idioma sprache 言語 语言 francais english espanol español españa latinoamerica latinoamérica portugues português brasil portugal deutsch german japanese 日本語 chinese chinois 简体中文 中文 fr en es es-419 pt de ja zh zh-cn')
  const translateRows: HTMLElement[] = []
  const translates = translateServerSupported()
  if (translates) {
    const trOn = translateEnabledByUser()
    const trToggleRow = kw(withRowIcon(
      switchRow(
        tr('Traduction du chat', 'Chat translation'),
        tr('Afficher le bouton de traduction dans les salons et messages privés.', 'Show the translate button in rooms and direct messages.'),
        trOn,
        () => {
          setTranslateEnabled(!translateEnabledByUser())
          again()
        },
      ),
      'globe',
      tr('Traduction du chat', 'Chat translation'),
    ), 'traduction translate langue language chat message')
    trToggleRow.id = 'set-translate-enabled'
    translateRows.push(trToggleRow)
    if (trOn) {
      const trSel = make('select', 'sselect') as HTMLSelectElement
      trSel.id = 'set-translate-lang'
      const autoOpt = document.createElement('option')
      autoOpt.value = ''
      const autoDetected = defaultTranslateTarget(null, typeof navigator !== 'undefined' ? navigator.language : '', lang)
      const autoLabel = TRANSLATE_LANGS.find((l) => l.code === autoDetected)?.native ?? autoDetected.toUpperCase()
      autoOpt.textContent = tr(`Automatique (${autoLabel})`, `Automatic (${autoLabel})`)
      trSel.append(autoOpt)
      for (const entry of TRANSLATE_LANGS) {
        const opt = document.createElement('option')
        opt.value = entry.code
        opt.textContent = entry.native
        trSel.append(opt)
      }
      trSel.value = normalizeTranslateLang(kept.get(TRANSLATE_TARGET_KEY)) ?? ''
      trSel.addEventListener('change', () => {
        kept.set(TRANSLATE_TARGET_KEY, trSel.value)
        if (trSel.value) recordRecentTranslateLang(trSel.value)
        translateFailedAuto.clear()
        translateState.translateAutoPausedUntil = 0
        translateState.translateUiRev += 1
        paintLines()
        again()
      })
      translateRows.push(kw(withRowIcon(
        setRow(
          tr('Langue de traduction', 'Translation language'),
          tr('Langue utilisée quand tu traduis un message ou un salon.', 'Target language when translating a message or room.'),
          trSel,
        ),
        'globe',
        tr('Langue de traduction', 'Translation language'),
      ), 'traduction translate langue language'))
    }
  }
  const ambSlot = make('div', 'amb-settings-slot')
  ambSlot.id = 'amb-settings-slot'
  ambSlot.dataset.feature = 'appearance.ambiances'
  ambSlot.append(buildAmbiancesPanel())
  const ambRow = kw(
    withRowIcon(setRow(tr('Ambiances', 'Ambiances'), tr('Fond du toit, intensité et accent calibré sur la palette.', 'Rooftop backdrop, intensity, and curated palette accent.'), ambSlot), 'palette', tr('Ambiances', 'Ambiances')),
    'ambiance fond wallpaper background theme custom image nuit crepuscule pluie matin accent',
  )
  ambRow.classList.add('srow-theme')

  const appearance = card({ icon: 'palette', title: t.groupAppearance },
    themeRow,
    ambRow,
    fontRow,
  )
  // Both languages side by side: the app's, and the one the chat is translated into.
  const words = card({ icon: 'globe', title: translates ? tr('Langue et traduction', 'Language & translation') : t.language },
    langRow,
    ...translateRows,
  )
  return [appearance, words]
}
