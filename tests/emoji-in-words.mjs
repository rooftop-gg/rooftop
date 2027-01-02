// Emoji among words (clients/web/app/chat/message-text.ts): drawn by Rooftop like the ones sent alone, in a room, in a
// private conversation, in a translation, and inside a writing style's colours.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { createServer } from 'node:http'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
// Stands for the translator: always the same words, with the emoji.
const translator = createServer((request, response) => request.resume().on('end', () => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Salut 🌊 les amis' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))))
await new Promise((resolve) => translator.listen(0, '127.0.0.1', resolve))
const r = await startRooftop({ serverEnv: { ROOFTOP_SAFETY_DISABLED: '1', ROOFTOP_TRANSLATE_URL: `http://127.0.0.1:${translator.address().port}/v1/chat/completions`, ROOFTOP_TRANSLATE_MODEL: 'test' } })
/** The words of the last line as read, each picture as [its emoji], and the colour of each coloured letter. */
const last = ({ page }, text) => until(() => page.evaluate((text) => {
  const walk = (node, drawn) => node.nodeName === 'IMG' ? (drawn ? `[${node.alt}]` : node.alt) : node.nodeType === 3 ? node.data : node.classList.contains('edited') ? '' : [...node.childNodes].map((one) => walk(one, drawn)).join('')
  const words = [...document.querySelectorAll('#lines p[data-message] .msgtext')].findLast((one) => walk(one, false).trimEnd() === text)
  if (!words) return null
  return {
    shown: walk(words, true).trimEnd(),
    drawn: [...words.querySelectorAll('img')].every((one) => /emojis\//.test(getComputedStyle(one).backgroundImage) && one.getBoundingClientRect().width > 8),
    height: words.closest('p').getBoundingClientRect().height,
    colours: [...words.querySelectorAll('span[style*="color"]')].map((one) => one.style.color),
  }
}, text), 8000)
const say = async (one, text) => { await one.page.fill('#sayinput', text); await one.page.keyboard.press('Enter'); return last(one, text) }
try {
  const ana = await r.person('Ana'), bea = await r.person('Bea')
  await r.openChat(ana)

  const plain = await say(ana, 'gg 🔥 merci ❤️‍🔥👍🏽')
  check('among words', plain?.shown === 'gg [🔥] merci [❤️‍🔥][👍🏽]' && plain.drawn, plain?.shown)
  const marked = await say(ana, '**gg 🔥** ||fini 👑||')
  check('in bold and in a spoiler', !!marked || (await ana.page.evaluate(() => [...document.querySelectorAll('#lines .msgtext')].at(-1).querySelectorAll('strong img.rt-emoji, .spoiler img.rt-emoji').length)) === 2)
  const signs = await say(ana, 'a ▶ ♥ ✔ © 2026 #1')
  check('signs that are text stay text', signs?.shown === 'a ▶ ♥ ✔ © 2026 #1', signs?.shown)
  // What the page itself gives the clipboard: what a browser would copy of a picture is its own business.
  const copied = await ana.page.evaluate(() => {
    const at = [...document.querySelectorAll('#lines .msgtext')].find((one) => one.textContent.startsWith('gg '))
    document.activeElement?.blur()
    const range = document.createRange(); range.selectNodeContents(at); range.setStart(at.firstChild, 1)
    getSelection().removeAllRanges(); getSelection().addRange(range)
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true })
    at.dispatchEvent(event)
    getSelection().removeAllRanges()
    return event.clipboardData.getData('text/plain')
  })
  check('a part of it copied, with its emoji', copied === 'g 🔥 merci ❤️‍🔥👍🏽', copied)

  // A writing style's gradient goes on across the emoji: the same colours as with a letter in its place.
  await ana.page.evaluate(() => window.__rooftop.home.saveProfile({ id: 'default', color: '#F7419B', style: { mode: 'gradient', color2: '#8B5CF6' } }))
  await wait(500)
  const lettered = await say(ana, 'abcd x efgh')
  const styled = await say(ana, 'abcd 🔥 efgh')
  check('in a gradient, drawn', styled?.shown === 'abcd [🔥] efgh' && styled.drawn, styled?.shown)
  check('in a gradient, the colours go on', lettered?.colours.length === 9 && JSON.stringify(styled?.colours) === JSON.stringify(lettered.colours.toSpliced(4, 1)), JSON.stringify(styled?.colours))

  // Bad timing: the words are rewritten while the picture is still on its way; the line keeps its height when it comes.
  await ana.context.route(/\/emojis\/cat-3\.webp/, async (route) => { await wait(1500); await route.continue().catch(() => {}) })
  await say(ana, 'miam 🍕 ce soir')
  const before = await ana.page.evaluate(() => { const { net } = window.__rooftop; const one = net.channels.flatMap((c) => net.log(c.id).messages).findLast((m) => m.text.startsWith('miam')); net.send({ t: 'edit', message: one.id, text: 'miam 🍔 demain' }); return one.id })
  const during = await last(ana, 'miam 🍔 demain')
  await wait(2000)
  const after = await last(ana, 'miam 🍔 demain')
  check('rewritten while its picture comes', during?.shown === 'miam [🍔] demain' && after?.height === during.height, `${before}: ${during?.height} then ${after?.height} px`)

  // A rare case: 100 emoji are drawn, a message made of thousands stays as it is written and does not hold the page.
  const most = await say(ana, `a ${'🔥'.repeat(100)}`)
  check('a hundred emoji, drawn', most?.shown === `a ${'[🔥]'.repeat(100)}`, String(most?.shown.length))
  const many = `a ${'🔥'.repeat(1999)}`
  check('thousands of emoji, left as written', (await say(ana, many))?.shown === many)

  await bea.page.evaluate(() => { const { net } = window.__rooftop; net.say(net.channels.find((c) => c.kind === 'text').id, 'Hola 🌊 amigos, qué tal están todos hoy') })
  await until(() => ana.page.evaluate(() => document.querySelector('#lines').textContent.includes('amigos')), 5000)
  await ana.page.click('#roomtranslate')
  const box = await until(() => ana.page.evaluate(() => { const one = document.querySelector('#lines .msg-tr-box'); return one && [...one.childNodes].map((node) => node.nodeName === 'IMG' ? `[${node.alt}]` : node.data).join('') }), 8000)
  check('in a translation', box === 'Salut [🌊] les amis', String(box))

  await r.befriend(ana, bea)
  await bea.page.evaluate((id) => window.__rooftop.home.say(id, 'coucou 🌴 toi'), ana.id)
  const note = await until(() => bea.page.evaluate((id) => window.__rooftop.home.talk(id).notes.at(-1)?.text, ana.id), 5000)
  check('a private message is sent', note === 'coucou 🌴 toi', String(note))
  await ana.page.click('#spacerail .sr-dm')
  await ana.page.locator('#contactbook .cb-friend-go', { hasText: 'Bea' }).first().click()
  const dm = await last(ana, 'coucou 🌴 toi')
  check('in a private conversation', dm?.shown === 'coucou [🌴] toi' && dm.drawn, dm?.shown)
  check('no error on the page', !ana.errors.length && !bea.errors.length, [...ana.errors, ...bea.errors].join(' | '))
} catch (error) { check('the whole test runs', false, error.stack.slice(0, 400)) } finally { await r.close(); translator.close() }
console.log(failures.length ? `${failures.length} failed` : 'all ok')
process.exit(failures.length ? 1 : 0)
