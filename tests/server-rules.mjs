// A server's rules on a phone turned sideways (640 x 360): the window fits the screen, its words
// scroll and « J'ai lu, j'entre » always shows, whole and on top. The real window (clients/web/app/spaces/
// rules-card.ts) with the real styles, drawn alone: no server, no account. Chromium without GPU.
import { chromium } from 'playwright'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const root = new URL('..', import.meta.url).pathname
const { outputFiles } = await build({ entryPoints: [`${root}clients/web/app/spaces/rules-card.ts`], bundle: true, write: false, format: 'iife', globalName: 'RulesCard' })
// The app's styles as the page loads them: each stylesheet of clients/web/index.html, in its order.
const src = (file) => readFileSync(`${root}clients/web/${file}`, 'utf8')
const styles = [...src('index.html').matchAll(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/g)].map(([, file]) => src(file)).join('\n')
const browser = await chromium.launch({ args: ['--disable-gpu', '--use-gl=disabled'] })
try {
  for (const viewport of [{ width: 640, height: 360 }, { width: 360, height: 640 }, { width: 1440, height: 900 }]) {
    const page = await browser.newPage({ viewport })
    await page.setContent(`<!doctype html><html><head><style>body{margin:0}${styles}</style></head><body></body></html>`)
    await page.addScriptTag({ content: outputFiles[0].text })
    const seen = await page.evaluate(() => {
      const box = (h) => { const one = document.createElement('div'); one.style.height = `${h}px`; return one }
      const banner = box(110)
      banner.className = 'srv-card-banner'
      const logo = box(48)
      logo.className = 'srv-card-logo'
      const { back, enter } = window.RulesCard.rulesCard({
        title: 'Bienvenue sur WoW Forever',
        rules: Array.from({ length: 10 }, (_, i) => `Règle ${i + 1} : ${'on se respecte et on joue ensemble '.repeat(6)}`.slice(0, 200)),
        enter: "J'ai lu, j'entre",
        banner,
        logo,
      })
      document.body.append(back)
      const at = enter.getBoundingClientRect()
      const card = back.querySelector('.srv-rules-card').getBoundingClientRect()
      const scroll = back.querySelector('.srv-rules-scroll')
      const onTop = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)
      return { enter: { top: at.top, bottom: at.bottom, height: at.height }, card: { top: card.top, bottom: card.bottom }, onTop: onTop === enter || enter.contains(onTop), scrolls: scroll.scrollHeight > scroll.clientHeight }
    })
    const where = `${viewport.width}x${viewport.height}`
    assert.ok(seen.card.top >= 0 && seen.card.bottom <= viewport.height, `${where}: the window fits the screen ${JSON.stringify(seen.card)}`)
    assert.ok(seen.enter.top >= 0 && seen.enter.bottom <= viewport.height && seen.enter.height >= 36, `${where}: the button shows whole ${JSON.stringify(seen.enter)}`)
    assert.ok(seen.onTop, `${where}: nothing covers the button`)
    assert.ok(seen.scrolls, `${where}: ten long rules scroll above the button`)
    await page.close()
  }
  // A site's host is never cut, even a long one in the narrow column: it goes on another line.
  {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } })
    await page.setContent(`<!doctype html><html><head><style>body{margin:0}${styles}</style></head><body></body></html>`)
    await page.addScriptTag({ content: outputFiles[0].text })
    const seen = await page.evaluate(() => {
      const column = document.createElement('div')
      column.style.width = '180px'
      const links = document.createElement('div')
      links.className = 'srv-card-links'
      const host = 'connexion-securisee.guilde-de-la-nuit.example.com'
      links.append(window.RulesCard.siteLink({ href: `https://${host}/un/chemin/assez/long`, host, rest: '/un/chemin/assez/long' }, '<svg class="ico"></svg>'))
      column.append(links)
      document.body.append(column)
      const shown = column.querySelector('.srv-card-host')
      const box = shown.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(shown)
      const words = range.getBoundingClientRect()
      return { right: Math.max(box.right, words.right), column: column.getBoundingClientRect().right, cut: shown.scrollWidth > shown.clientWidth + 1 }
    })
    assert.ok(!seen.cut && seen.right <= seen.column + 1, `the host shows whole in a 180 px column ${JSON.stringify(seen)}`)
    await page.close()
  }
  console.log('server rules: the button shows at 640x360, 360x640 and 1440x900; a long host shows whole')
} finally {
  await browser.close()
}
