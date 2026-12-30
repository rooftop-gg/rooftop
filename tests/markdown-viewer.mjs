// End-to-end verification of attached Markdown (.md) rendering in the Web file viewer:
// - Attaching a `.md` file in chat and opening it renders formatted headings, bold/italic/code,
//   task list, GFM pipe table, blockquote, horizontal rule, safe link, escaped raw HTML (zero XSS),
//   and non-fetching image caption.
// - Raw / Rendered toggle button switches between formatted article and raw monospace `<pre>`,
//   and plain `.txt` files keep the toggle hidden.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const shots = process.env.ROOFTOP_SHOTS ?? join(new URL('..', import.meta.url).pathname, 'dist', 'shots', 'markdown-viewer')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const SAMPLE_MD = [
  '# Guide Rooftop',
  '',
  'こんにちは **太字**、*斜体*、~~取消~~、`inline_code` et [rooftop.gg](https://rooftop.gg).',
  '',
  '> Citation multi-ligne avec **accent**.',
  '> Deuxième ligne.',
  '',
  '- [x] Rendu Markdown natif',
  '- [ ] Bascule Brut / Rendu',
  '  - Sous-élément indenté',
  '',
  '| Plateforme | Statut | Taille |',
  '|---|:---:|---:|',
  '| Web | **OK** | `12 Ko` |',
  '| Desktop | **OK** | `14 Ko` |',
  '',
  '```ts',
  'const safe = "<script>alert(1)</script>"',
  '```',
  '',
  '---',
  '',
  '<script>window.__mdXss = true</script> [bad](javascript:alert(1)) ![banner](https://evil.invalid/track.png)',
].join('\n')

const r = await startRooftop()
try {
  const nina = await r.person('Nina', { width: 1280, height: 800 })
  const n = nina.page
  await n.click('#spacerail [data-space-slug]')
  await r.openChat(nina, 'Lobby')

  // Upload and send a `.md` attachment via the « + » of the bar
  await n.click('#say .say-plus')
  const [fc1] = await Promise.all([n.waitForEvent('filechooser'), n.click('#menu [data-plus="file"]')])
  await fc1.setFiles({
    name: 'guide.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(SAMPLE_MD, 'utf8'),
  })
  await n.waitForSelector('#tray .tile')
  await n.press('#sayinput', 'Enter')
  const mdCard = await until(async () => (await n.locator('.filecard[data-file-name="guide.md"]').count()) > 0, 10_000)
  check('attached guide.md appears in chat', !!mdCard)

  await n.locator('.filecard[data-file-name="guide.md"]').first().click()
  const opened = await until(async () => await n.isVisible('#viewer article.viewertext.viewermd'), 8000)
  check('clicking guide.md opens rendered Markdown sheet by default', !!opened)

  const inspect = await n.evaluate(() => {
    const md = document.querySelector('#viewer article.viewertext.viewermd')
    if (!md) return null
    return {
      h1: md.querySelector('h1')?.textContent ?? '',
      strongCount: md.querySelectorAll('strong').length,
      tableRows: md.querySelectorAll('table tbody tr').length,
      taskChecked: md.querySelectorAll('.vmd-check.on').length,
      taskTotal: md.querySelectorAll('.vmd-check').length,
      codeLang: md.querySelector('.vmd-code-lang')?.textContent ?? '',
      safeLinkHref: md.querySelector('a')?.getAttribute('href') ?? '',
      linkCount: md.querySelectorAll('a').length,
      imgTagCount: md.querySelectorAll('img').length,
      imgBadgeText: md.querySelector('.vmd-img')?.textContent ?? '',
      scriptTagCount: md.querySelectorAll('script').length,
      xssFlag: Boolean(window.__mdXss),
      rawScriptText: md.textContent?.includes('<script>window.__mdXss = true</script>') ?? false,
      overflowX: md.scrollWidth > md.clientWidth + 2,
    }
  })
  check('Markdown renders heading, bold, table, tasks, code block, safe link', Boolean(
    inspect
    && inspect.h1 === 'Guide Rooftop'
    && inspect.strongCount >= 4
    && inspect.tableRows === 2
    && inspect.taskChecked === 1
    && inspect.taskTotal === 2
    && inspect.codeLang === 'ts'
    && inspect.safeLinkHref === 'https://rooftop.gg'
    && inspect.linkCount === 1
  ), JSON.stringify(inspect))
  check('Zero XSS execution, zero javascript: links, zero external image fetches', Boolean(
    inspect
    && inspect.scriptTagCount === 0
    && !inspect.xssFlag
    && inspect.rawScriptText
    && inspect.imgTagCount === 0
    && inspect.imgBadgeText === 'banner'
  ), JSON.stringify(inspect))
  check('Rendered Markdown sheet has zero horizontal overflow', Boolean(inspect && !inspect.overflowX), JSON.stringify(inspect))

  // Toggle button is visible and flips Rendered <-> Raw cleanly
  check('Raw/Rendered toggle button (#viewermode) is visible for .md', await n.isVisible('#viewermode'))
  await wait(250)
  await n.screenshot({ path: join(shots, 'web-md-rendered-dark.png') })

  await n.click('#viewermode')
  const rawVisible = await until(async () => await n.isVisible('#viewer pre.viewertext') && !(await n.isVisible('#viewer article.viewermd')), 3000)
  check('clicking #viewermode switches to raw monospace source', !!rawVisible)
  const rawText = await n.textContent('#viewer pre.viewertext')
  check('raw source preserves untouched Markdown text', rawText === SAMPLE_MD)
  await wait(200)
  await n.screenshot({ path: join(shots, 'web-md-raw-dark.png') })

  await n.click('#viewermode')
  const backRendered = await until(async () => await n.isVisible('#viewer article.viewertext.viewermd'), 3000)
  check('clicking #viewermode again returns to rendered Markdown', !!backRendered)

  await n.keyboard.press('Escape')
  await until(async () => !(await n.isVisible('#viewer')), 3000)

  // Plain .txt file must stay raw monospace with #viewermode hidden
  await n.click('#say .say-plus')
  const [fc2] = await Promise.all([n.waitForEvent('filechooser'), n.click('#menu [data-plus="file"]')])
  await fc2.setFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('# Not markdown\nplain text only', 'utf8'),
  })
  await n.waitForSelector('#tray .tile')
  await n.press('#sayinput', 'Enter')
  await until(async () => (await n.locator('.filecard[data-file-name="notes.txt"]').count()) > 0, 10_000)
  await n.locator('.filecard[data-file-name="notes.txt"]').first().click()
  const txtOpened = await until(async () => await n.isVisible('#viewer pre.viewertext'), 8000)
  check('plain .txt file opens in raw monospace view', !!txtOpened)
  check('#viewermode stays hidden for plain .txt files', !(await n.isVisible('#viewermode')))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\n${failures.length} failure(s): ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nall good')
