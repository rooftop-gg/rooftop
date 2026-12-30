// What a person sees at a glance and a test does not unless asked: a button that shows only an icon
// is square and its icon sits in the middle. Half a pixel of tolerance, for the window's own rounding.
export const crookedIcons = (page) => page.evaluate(() => {
  const crooked = []
  for (const button of document.querySelectorAll('button')) {
    const box = button.getBoundingClientRect()
    const icons = button.querySelectorAll(':scope > svg')
    if (!box.width || !button.checkVisibility() || icons.length !== 1 || button.textContent.trim()) continue
    const glyph = icons[0].getBoundingClientRect()
    const off = Math.max(Math.abs(glyph.left + glyph.width / 2 - box.left - box.width / 2), Math.abs(glyph.top + glyph.height / 2 - box.top - box.height / 2))
    // The chevrons beside a dock button are tall on purpose.
    const needSquare = !button.classList.contains('dock-chev')
    if ((needSquare && Math.abs(box.width - box.height) > 0.5) || off > 0.5) crooked.push(`${button.id || button.className || button.dataset.act || 'button'} ${box.width.toFixed(1)}x${box.height.toFixed(1)}, off by ${off.toFixed(1)}`)
  }
  return crooked
})

// A button says one thing on one line, whole. A name in a row may end in dots: that is someone's name, not a label.
// A line of the settings that is a button says its name on one line, and under it a sentence that may wrap.
export const brokenLabels = (page) => page.evaluate(() => {
  const broken = []
  for (const button of document.querySelectorAll('button:not(.go, .card, .what, #servername, #me, .status-opt)')) {
    if (!button.getBoundingClientRect().width || !button.checkVisibility()) continue
    const label = button.textContent.trim().slice(0, 40)
    if (!label) continue
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent.trim()) continue
      if (button.matches('.srow, .option') && text.parentElement?.closest('small')) continue
      // A guide card's sentence is a paragraph: it may take two lines, never be cut.
      if (button.matches('.lobby-guide-item') && text.parentElement?.closest('.lobby-guide-item-desc')) {
        const box = button.getBoundingClientRect(), range = document.createRange()
        range.selectNodeContents(text)
        const words = range.getBoundingClientRect()
        if (words.right > box.right + 1 || words.bottom > box.bottom + 1) broken.push(`"${label}" cut: needs ${Math.ceil(words.width)}x${Math.ceil(words.height)}, has ${Math.floor(box.width)}x${Math.floor(box.height)}`)
        continue
      }
      const range = document.createRange()
      range.selectNodeContents(text)
      const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
      if (lines > 1) broken.push(`"${label}" on ${lines} lines`)
      const box = button.getBoundingClientRect()
      const words = range.getBoundingClientRect()
      if (!words.width) continue
      if (words.right > box.right + 1 || words.left < box.left - 1) broken.push(`"${label}" cut: needs ${Math.ceil(words.width)}, has ${Math.floor(box.width)}`)
    }
  }
  return broken
})

// The sign-in form and the language row under it: the pixels between them, below zero when they overlap.
// On a 1280x800 Windows screen "Get a code" sat on "Français English" (Store install, 2026-11-06).
export const doorClear = (page) => page.evaluate(() => {
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility()).map((element) => element.getBoundingClientRect())
  const door = shown('#door > *, #door form > *')
  const langs = shown('#loginlang > *')
  return Math.round(Math.min(...langs.map((box) => box.top)) - Math.max(...door.map((box) => box.bottom)))
})

// What the eye checks first: an icon drawn whole inside its frame (the hang-up's once ran off its corners), a button's
// words in its vertical middle, and the things of one row on one middle line. A pixel of tolerance, for rounding.
export const offCenter = (page) => page.evaluate(() => {
  const off = []
  const name = (el) => el.id ? `#${el.id}` : `${(el.className && typeof el.className === 'string' ? el.className : el.tagName).split(' ')[0]}`
  const shown = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0
  for (const svg of document.querySelectorAll('button svg.ico')) {
    if (!shown(svg)) continue
    // The drawing's real outline, point by point (a rotated drawing's own box is the rotated square's, far too big).
    const toSvg = svg.getCTM().inverse()
    let out = false
    for (const shape of svg.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse')) {
      const m = toSvg.multiply(shape.getCTM()), length = shape.getTotalLength()
      for (let i = 0; i <= 120 && !out; i++) {
        const at = shape.getPointAtLength((length * i) / 120).matrixTransform(m)
        out = at.x < -0.01 || at.y < -0.01 || at.x > 24.01 || at.y > 24.01
      }
    }
    if (out) off.push(`${name(svg.closest('button'))}: its icon runs out of its frame`)
  }
  for (const button of document.querySelectorAll('button.b:not(.b-row)')) {
    if (!shown(button)) continue
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent.trim() || !text.parentElement.checkVisibility()) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      const words = range.getBoundingClientRect(), box = button.getBoundingClientRect()
      const gap = (words.top + words.bottom) / 2 - (box.top + box.bottom) / 2
      if (Math.abs(gap) > 1.5) off.push(`${name(button)} "${text.textContent.trim().slice(0, 16)}": ${gap.toFixed(1)} px off its middle`)
      break
    }
  }
  for (const row of document.querySelectorAll('.oneself, .controls, .server, .bar, .status, .talkhead, .dock .switch, #say, .seg, .loginlang')) {
    if (!shown(row)) continue
    // A room's head is two lines on purpose (its name over « 4 en vocal · sujet »): each of its lines is held instead.
    if (row.matches('.talkhead') && getComputedStyle(row).display === 'grid') {
      const lines = new Map()
      for (const kid of row.children) {
        if (!shown(kid)) continue
        const at = getComputedStyle(kid).gridRowStart, end = getComputedStyle(kid).gridRowEnd
        // What stands across both lines (« Inviter », the back arrow) is centred on the two of them.
        if (Number(end) - Number(at) > 1) continue
        if (!lines.has(at)) lines.set(at, [])
        lines.get(at).push(kid)
      }
      const sub = row.querySelector('.roomsub')
      if (sub && shown(sub)) lines.set('sub', [...sub.children].filter(shown))
      for (const [at, kids] of lines) {
        const middles = kids.map((kid) => { const r = kid.getBoundingClientRect(); return (r.top + r.bottom) / 2 })
        if (middles.length > 1 && Math.max(...middles) - Math.min(...middles) > 1) off.push(`${name(row)} line ${at}: its things are ${(Math.max(...middles) - Math.min(...middles)).toFixed(1)} px apart in height`)
      }
      continue
    }
    const kids = [...row.children].filter((kid) => shown(kid) && getComputedStyle(kid).position !== 'absolute')
    const middles = kids.map((kid) => { const r = kid.getBoundingClientRect(); return (r.top + r.bottom) / 2 })
    if (middles.length > 1 && Math.max(...middles) - Math.min(...middles) > 1) off.push(`${name(row)}: its things are ${(Math.max(...middles) - Math.min(...middles)).toFixed(1)} px apart in height`)
  }
  return off
})

// Every word and every icon on screen against what is really under it: WCAG 2.2 AA, 4.5:1 for text, 3:1 for large text
// (24 px, or 18.66 px bold) and for an icon (1.4.11). Colours are read as the window draws them, oklch and color-mix
// included, through a canvas; the backgrounds are stacked from the window down. Over a picture or a gradient nothing
// can be read this way: that text is left to the eye. A disabled control is not held to it, as WCAG says. The chosen
// one of a few tabs is told two ways, as Apple draws it: a fill of its own on the track, and its words in bold.
export const lowContrast = (page) => page.evaluate(async () => {
  // What the eye settles on: a fade still under way is read where it ends, never halfway (a loop never ends: left out).
  await Promise.all(document.getAnimations().filter((one) => one.effect?.getComputedTiming().endTime !== Infinity).map((one) => one.finished.catch(() => undefined)))
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgba = (css) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = '#000'; paint.fillStyle = css; paint.fillRect(0, 0, 1, 1); const d = paint.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255] }
  const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3])).concat(1)
  const light = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const ratio = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${[...el.classList].slice(0, 3).map((k) => `.${k}`).join('')}`
  /** What is drawn under an element, or null over a picture. */
  const ground = (el) => {
    const chain = []
    for (let at = el; at; at = at.parentElement) chain.push(at)
    let under = [255, 255, 255, 1], fade = 1
    for (const at of chain.reverse()) {
      const style = getComputedStyle(at)
      if (style.backgroundImage !== 'none' && at !== document.documentElement && at !== document.body) return null
      fade *= Number(style.opacity)
      const fill = rgba(style.backgroundColor)
      if (fill[3] > 0) under = over(fill, under)
    }
    return { under, fade }
  }
  const low = []
  const seen = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) }
  const judge = (el, colour, need, what) => {
    if (el.closest(':disabled, [aria-disabled=true], .scene, #front')) return
    const at = ground(el)
    if (!at) return
    const ink = rgba(colour)
    const drawn = over([ink[0], ink[1], ink[2], ink[3] * at.fade], at.under)
    const got = ratio(drawn, at.under)
    if (got < need) low.push(`${name(el)} ${what} ${got.toFixed(2)} < ${need}`)
  }
  for (const el of document.querySelectorAll('body *')) {
    if (el.matches('svg *, style, script') || !seen(el)) continue
    const style = getComputedStyle(el)
    if (el.matches('svg.ico')) { judge(el, style.color, 3, 'icon'); continue }
    const text = [...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join('').trim()
    const size = parseFloat(style.fontSize), bold = Number(style.fontWeight) >= 700
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5
    if (text) judge(el, style.color, need, `"${text.slice(0, 24)}"`)
    if (el.matches('input:placeholder-shown, textarea:placeholder-shown')) judge(el, getComputedStyle(el, '::placeholder').color, 4.5, 'placeholder')
    if (el.matches('.b-tab:is(.on, [aria-checked=true])') && el.parentElement) {
      const other = [...el.parentElement.children].find((one) => one !== el && one.matches('.b-tab:not(.on, [aria-checked=true])') && seen(one))
      const at = ground(el.parentElement), fill = rgba(style.backgroundColor)
      const apart = at ? ratio(over(fill, at.under), at.under) : 9
      if (other && (apart < 1.08 || Number(style.fontWeight) < 600 || Number(getComputedStyle(other).fontWeight) >= 600)) low.push(`${name(el)} chosen "${el.textContent.trim().slice(0, 16)}" told by fill ${apart.toFixed(2)} and weight ${style.fontWeight} against ${getComputedStyle(other).fontWeight}`)
    }
  }
  return [...new Set(low)]
})

// A text-channel header keeps its title on the left and clusters its action buttons tightly on the right
// (never spread evenly across the whole window by `justify-content: space-between`).
export const headerClustered = (page) => page.evaluate(() => {
  const head = document.querySelector('#win.extended.inroom.chanread .talkhead')
  if (!head || !head.checkVisibility()) return { ok: false, reason: 'chanread .talkhead not visible' }
  const hBox = head.getBoundingClientRect()
  const label = head.querySelector('#talklabel')
  const lBox = label?.getBoundingClientRect()
  const actionSel = '#roomjoinvoice, #roomwatch, #roominvite, #roomtranslate, #roomfav, #roomnotify, #roompins, #roomsettings, #roomsearch, #membersbtn'
  const actions = [...head.querySelectorAll(actionSel)]
    .filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 0)
    .map((el) => ({ id: el.id, r: el.getBoundingClientRect() }))
    .sort((a, b) => a.r.left - b.r.left)
  const gaps = []
  for (let i = 1; i < actions.length; i++) {
    const gap = Math.round(actions[i].r.left - actions[i - 1].r.right)
    if (gap > 24) gaps.push(`${actions[i - 1].id}->${actions[i].id}:${gap}px`)
  }
  const labelLeft = lBox ? Math.round(lBox.left - hBox.left) : -1
  const lastRightGap = actions.length ? Math.round(hBox.right - actions[actions.length - 1].r.right) : 0
  return {
    ok: !!lBox && labelLeft <= 80 && gaps.length === 0 && lastRightGap <= 32,
    headW: Math.round(hBox.width),
    labelLeft,
    actionCount: actions.length,
    gaps,
    lastRightGap,
  }
})

// Generic UI containment guardrail: no visible text node inside `rootSelector` may bleed past its
// own box's right edge (nor trigger unintended horizontal scroll on non-ellipsized containers).
export const textContained = (page, rootSelector) => page.evaluate((sel) => {
  const root = document.querySelector(sel)
  if (!root || !root.checkVisibility()) return { ok: false, reason: `${sel} not visible`, issues: [] }
  const issues = []
  const rBox = root.getBoundingClientRect()
  const rootSw = root.scrollWidth
  const rootCw = root.clientWidth
  if (rootSw > rootCw + 2) issues.push(`root ${sel} horizontal overflow ${rootSw} > ${rootCw}`)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent || !node.textContent.trim()) continue
    const el = node.parentElement
    if (!el || !el.checkVisibility()) continue
    const cs = getComputedStyle(el)
    if (cs.overflowX === 'hidden' && cs.textOverflow === 'ellipsis') continue
    if (el.closest('pre, code, .mdpre-code')) continue
    const box = el.getBoundingClientRect()
    if (box.width <= 1 || box.height <= 1) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const words = range.getBoundingClientRect()
    if (words.width <= 1) continue
    if (words.right > box.right + 1.5 || words.right > rBox.right + 1.5 || words.left < box.left - 1.5 || words.left < rBox.left - 1.5) {
      issues.push(`${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')}: "${node.textContent.trim().slice(0, 32)}" left=${Math.round(words.left)}..${Math.round(words.right)} vs box=${Math.round(box.left)}..${Math.round(box.right)}`)
    }
  }
  return { ok: issues.length === 0, issues: issues.slice(0, 10) }
}, rootSelector)
