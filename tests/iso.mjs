// The web app against the desktop app, the reference: the same screens side by side, measured to the pixel.
// `npm run test:iso` builds both, then measures them twice: on a server without GIFs, and on one that has them (`--gifs`).
// Pictures of both go to dist/shots/iso (and iso-gifs), to see what the numbers say.
// To hold one more control: add its pair to PAIRS (or to a screen's own pairs), bring the web to the desktop's place, push.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { startDesktop } from './desktop.mjs'
import { cardsGone, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const GIFS = process.argv.includes('--gifs')
const shots = join(process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots'), GIFS ? 'iso-gifs' : 'iso')
mkdirSync(shots, { recursive: true })
const TOLERANCE = 0.5 // px: a browser may land between two pixels
const EDGE = 8 // of 255: the bar's quiet edge is a shade apart on each; the violet of someone who writes is a hundred away
const SHADE = 4 // of 255: the see-through white of a strong border is 0.125 on the web, 0.141 on the desktop
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

/** [desktop element id (`room-row-*1`: the second whose id begins so), web selector]: same place, same size, on every screen. */
const PAIRS = [
  ['rail-home', '#spacerail .sr-home'],
  ['rail-dm', '#spacerail .sr-dm'],
  ['rail-loot', '#spacerail .sr-loot'],
  ['rail-space-hub', '#spacerail [data-space-slug="hub"]'],
  ['rail-add-space', '#spacerail .sr-add'],
  ['top-search', '#topsearch'],
]
/** As wide as its words, which the two apps do not draw to the same width. */
const TEXT = 2.5
/** One's profile, its microphone, headphones and settings, at the foot of the column or on the home. */
const dock = (at) => [
  ['udock-profile', `${at} .udock-profile`],
  ['udock-mic-split', `${at} [data-feature="dock.mic"]`],
  ['udock-mic', `${at} [data-feature="dock.mic"] .udock-smain`],
  ['udock-mic-chev', `${at} [data-feature="dock.mic"] .udock-schev`],
  ['udock-head-split', `${at} [data-feature="dock.headphone"]`],
  ['udock-head', `${at} [data-feature="dock.headphone"] .udock-smain`],
  ['udock-head-chev', `${at} [data-feature="dock.headphone"] .udock-schev`],
  ['udock-settings', `${at} .udock-gear`],
]
/** One's voice, above it, while in a room or a call. */
const VOICE = [
  ['udock-conn-info', '#contactbook .udock-conn-btn'],
  ['udock-leave', '#contactbook .udock-leave'],
  ['udock-cam', '#contactbook [data-feature="dock.camera"]'],
  ['udock-share', '#contactbook [data-feature="dock.screen_share"]'],
  ['udock-sfx', '#contactbook .udock-sfx', 1],
  ['udock-wizz', '#contactbook .udock-qbtn.udock-wizz'],
  ['dock-mic', '#mic'],
  ['dock-deaf', '#head'],
  ['dock-cam', '#cam'],
  ['dock-share', '#share'],
  ['dock-soundbox', '#docksound'],
  ['dock-tools', '#docktools'],
  ['dock-leave', '#leave'],
]
/** The bar one writes in, button by button: the same everywhere, `at` its form. The wizz is a private conversation's; the
 * sounds are too, and a room's only for who talks in one: nobody does here. The GIFs are on neither app when the server has none. */
const bar = (at, { friend = true, wide } = {}) => [
  ['say-composer-box', at, wide],
  ['chat-more-btn', `${at} .say-plus`],
  ['chat-gif-btn', `${at} .say-gif`, TOLERANCE, GIFS],
  ['chat-emoji-btn', `${at} .say-emoji`],
  ['chat-sound-btn', `${at} .say-sound`, TOLERANCE, friend],
  ['chat-wizz-btn', `${at} .say-wizz`, TOLERANCE, friend],
  ['chat-voice-note', `${at} .say-mic`],
]
const HOME = [
  ['pr-invite', '#homeview .hv-story-invite'],
  ...dock('#homedock'),
]
/** A server open on its first text room, where one arrives: its head, its card, its list, and the head of the room. */
const SERVER = [
  ['space-srv-head', '#contactbook .cb-srv-head'],
  ['space-srv-invite', '#contactbook .cb-srv-acts .cb-srv-act:not(#spacename)'],
  ['server-card-body', '#contactbook .srv-card-body'],
  ['sidebar-events-btn', '#contactbook .cb-events-btn'],
  ['cat-text-head', '#contactbook .cb-cat'],
  ['cat-text-toggle', '#contactbook .cb-cat .cb-cat-toggle', TEXT],
  ['room-row-*0', '#contactbook .cb-room.on'],
  ['room-more-*0', '#contactbook .cb-room.on .cb-room-more'],
  ['cat-voice-head', '#contactbook .cb-cat ~ .cb-cat'],
  ['room-row-*1', '#contactbook .cb-cat ~ .cb-cat + .cb-room'],
  ['text-chan-head', '.talkhead'],
  ['room-invite-btn', '#roominvite'],
  ['room-head-fav', '#roomfav'],
  ['room-head-search', '#roomsearch'],
  ['room-head-pins', '#roompins'],
  ['room-head-settings', '#roomsettings'],
  ['text-chan-members', '#membersbtn'],
  ['chat-empty-title', '#emptyroom h2'],
  ...bar('#say', { friend: false }),
  ...dock('#contactbook'),
  ['mem-row-*0', '#memberspanel .mp-row'],
  ['mem-row-*1', '#memberspanel .mp-sec ~ .mp-sec .mp-row'],
]
/** Messages before any friend: the column says how to add one, and so does the screen. */
const MESSAGES = [
  ['cb-new-group-btn', '#contactbook .cb-newgroup-btn'],
  ['cb-add-friend-toggle', '#contactbook .cb-addfriend-btn'],
  ['cb-copy-my-link', '#contactbook .cb-copy-my-link'],
  ['messages-empty-quick-voice', '#dmnone .dn-voice', TEXT],
  ['messages-empty-add-friend', '#dmnone .dn-add', TEXT],
  ['messages-empty-add-server', '#dmnone .dn-server', TEXT],
  ...dock('#contactbook'),
]
/** A conversation: its line in the column, its head, and where one writes. */
const TALK = [
  ['cb-new-group-btn', '#contactbook .cb-newgroup-btn'],
  ['cb-add-friend-toggle', '#contactbook .cb-addfriend-btn'],
  ['msg-sort-recent', '#contactbook .cb-sort-btn'],
  ['msg-sort-presence', '#contactbook .cb-sort-btn + .cb-sort-btn'],
  ['cb-f-*0', '#contactbook .cb-friend .cb-friend-go'],
  ['dm-invite-room-btn', '#dminvite', TEXT],
  ['dm-call-btn', '#call', TEXT],
  ['dm-head-translate', '#roomtranslate'],
  ['dm-search-btn', '#dmsearchbtn'],
  ['dm-pins-btn', '#dmpinsbtn'],
  ['dm-info-toggle-btn', '#dminfobtn'],
  ['chat-empty-title', '#emptyroom h2'],
  ...bar('#say'),
  ...dock('#contactbook'),
]
/** The home while a friend talks in a room: their pill, the room's card, the rows of what is on. */
const LIVE = [
  ['pr-v-*0', '#homeview .hv-voice-pill', TEXT],
  ['pr-invite', '#homeview .hv-story-invite', TEXT],
  ['home-hero-live', '#homeview .hv-hero'],
  ['home-hero-fav', '#homeview .hv-hero .hv-room-fav'],
  ['home-hero-join', '#homeview .hv-hero-join', 3.5],
  ['home-catchup-row-0', '#homeview .hv-cu-row'],
  ['home-catchup-join-0', '#homeview .hv-cu-join', TEXT],
  ...dock('#homedock'),
]
/** A voice room, one of those who talk there. */
const ROOM = [
  ['room-row-*1', '#contactbook .cb-room.live'],
  ['room-occ-*0', '#contactbook .cb-room-person'],
  ['room-invite-btn', '#roominvite', TEXT],
  ['room-head-fav', '#roomfav'],
  ['room-head-search', '#roomsearch'],
  ['room-head-settings', '#roomsettings'],
  ['lobby-guide-hide', '#roomstage .lobby-guide-toggle', TEXT],
  ['lobby-guide-card-*0', '#roomstage .lobby-guide-item', 1],
  ['lobby-guide-card-*1', '#roomstage .lobby-guide-item + .lobby-guide-item', 1],
  ['seat-*0', '#roomstage .stage-seat'],
  ['seat-*2', '#roomstage .stage-seat + .stage-seat + .stage-seat'],
  ['dock-wizz', '#dockwizz'],
  ...VOICE,
  ...dock('#contactbook'),
]
/** A friend's call: its stage beside the messages. */
const CALL = [
  ['dm-hangup-btn', '#call', TEXT],
  ['dm-head-translate', '#roomtranslate'],
  ['dm-search-btn', '#dmsearchbtn'],
  ['dm-pins-btn', '#dmpinsbtn'],
  ['seat-*0', '#callstrip .seat'],
  ['callline-*0', '#lines .wizzline', 1],
  ...bar('#say', { wide: 1 }),
  ...VOICE,
  ...dock('#contactbook'),
]
/** What was said between two, `at` its lines: the day, then a word of the friend's, the next one under it, and one's own. */
const said = (at) => [
  ['chat-day-', `${at} .day`, 3, true, TEXT], // centred
  ['dm-face-*0', `${at} .dm-theirs.opens > .face`],
  ['dm-time-*0', `${at} .dm-theirs.opens > .who time`, TEXT],
  ['dm-bubble-wrap-*0', `${at} .dm-theirs.opens > .bub`, TEXT],
  ['dm-bubble-wrap-*1', `${at} .dm-theirs.follows > .bub`, TEXT],
  ['dm-face-*1', `${at} .dm-mine.opens > .face`],
  ['dm-time-*1', `${at} .dm-mine.opens > .who time`, TEXT],
  ['dm-bubble-wrap-*2', `${at} .dm-mine.opens > .bub`, TEXT],
]
/** A group's: bubbles as between two, each of the others with their name. */
const GROUP = [
  ['chat-day-', '#lines .day', 3, true, TEXT],
  ['dm-face-*0', '#lines .dm-theirs.opens > .face'],
  ['dm-bubble-wrap-*0', '#lines .dm-theirs.opens > .bub', TEXT],
  ['dm-bubble-wrap-*1', '#lines .dm-theirs.follows > .bub', TEXT],
]
/** The text of a room, in lines: as high, as far from each other, their faces as big and at the same place. */
const LINES = [
  ['chat-day-', '#lines .day', 3, true, TEXT],
  ['chat-fresh', '#lines .newsince', Infinity, true, Infinity], // its words on the desktop app, its whole line on the web: as high, at the same height
  ['msg-row-*0', '#lines p[data-message]'],
  ['msg-av-*0', '#lines p.opens > .face'],
  ['msg-row-*1', '#lines p.follows'],
  ['msg-row-*2', '#lines p.follows + p.follows'],
]
/** « + » of the bar: as wide, its rows as high. The bar stands on half a pixel, which each app rounds its own way. */
const PLUS = [
  ['mwm-file', '#menu [data-plus="file"]'],
  ['mwm-style', '#menu [data-plus="style"]'],
  ['mwm-translate', '#menu [data-plus="translate"]'],
].map(([id, web]) => [id, web, TOLERANCE, true, 1])
/** The bar under its menu: nobody writes in it, so it has no ring of someone who does. */
const UNDER = [['say-composer-box', '#say']]
/** The board of the bar, on one of its tabs: over the bar, right side on right side. */
const board = (field, find, ...inside) => [
  ['picker-board', '#board'],
  ['bt-gif', '#board [data-board="gif"]', TEXT, GIFS],
  ['bt-em', '#board [data-board="emoji"]', TEXT, true, TEXT],
  ['bt-sbx', '#board [data-board="sound"]', TEXT, true, TEXT],
  [field, find],
  ...inside,
]
/** Its emoji: the most used, then by kind, and the kinds at its foot. */
const EMOJI = [
  ['em-rec-0', '#board .emojigrid .b'],
  ['em-rec-*7', '#board .emojigrid .b >> nth=7'],
  ['em-cat-recent', '#emojicats .b'],
  ['em-cat-*1', '#emojicats .b >> nth=1'],
  ['em-def-0', '#board .emojigrid >> nth=1 >> .b >> nth=0'],
  ['em-def-10', '#board .emojigrid >> nth=1 >> .b >> nth=10'],
]
/** Its sounds, and what one comes in with. */
const SOUNDS = [
  ['sbx-*2', '#board .soundtile'], // after the search and its field
  ['sbx-*3', '#board .soundtile >> nth=1'],
  ['sbx-*5', '#board .soundtile >> nth=3'],
  ['sbx-entrance-pick', '#soundfoot .soundbox-entrance-select', TEXT],
]
/** What only the site has, said out loud: the day the desktop app has it too, this fails, and it goes to its screen's pairs. */
const SITE_ONLY = [['room-head-translate', '#roomtranslate', 'the button that translates a room']]
/** A small window on a friend, its head, and the round bubble that opens it. */
const BUBBLE = [
  ['dm-dock-win-0', '#dmdock .dmd-win'],
  ['dm-dock-face-0', '#dmdock .dmd-head .dmd-face'],
  ['dm-dock-grow-0', '#dmdock .dmd-grow'],
  ['dm-dock-fold-0', '#dmdock .dmd-fold'],
  ['dm-dock-close-0', '#dmdock .dmd-close'],
  ['NamedInteger("dm-dock-bubble", 0)', '#dmdock .dmd-bubble'],
  ['NamedInteger("dm-dock-bubble-state", 0)', '#dmdock .dmd-bubble .presence'],
  ['NamedInteger("dm-dock-bubble-x", 0)', '#dmdock .dmd-x'],
  ...bar('#dmdock .dmd-win .say'),
]
/** Adding a server. */
const ADD = [
  ['add-space-modal', '#addspacemodal .asm-card'],
  ['add-space-close', '#addspacemodal .asm-close'],
  ['flc-quick-voice', '#flc-quick-voice'],
  ['add-space-private', '#addspacemodal .asm-opt', TEXT],
  ['add-space-public', '#addspacemodal .asm-opt + .asm-opt', TEXT],
  ['add-space-submit', '#addspacemodal .asm-submit', TEXT],
  ['add-space-join', '#addspacemodal .asm-join-btn', TEXT],
]
/** A server's settings, on « Général »: the window, its tabs, its cross. */
const SETTINGS = [
  ['so-tab-overview', '#ssm-tab-overview'],
  ['so-tab-roles', '#ssm-tab-roles'],
  ['so-tab-voice_emojis', '#ssm-tab-voice_emojis'],
  ['so-tab-members', '#ssm-tab-members'],
  ['so-tab-audit', '#ssm-tab-audit'],
  ['so-close', '.ssm-head .asm-close'],
]
/** The search of the messages under the magnifier, just opened: its first suggestion is chosen. */
const SEARCH = [
  ['msg-search', '.msgsearch'],
  ['msg-search-field', '.msgsearch .searchfield'],
  ['msg-search-close', '.msgsearch .searchclose'],
  ['msg-search-scope-current', '.msgsearch .searchscope-btn', TEXT],
  ['msg-search-suggest', '.msgsearch .searchsuggest'],
  ['NamedInteger("msg-search-suggest-item", 0)', '.msgsearch .searchsuggest-item >> nth=0'],
  ['NamedInteger("msg-search-suggest-item", 1)', '.msgsearch .searchsuggest-item >> nth=1'],
]
/** Its colours: each at a place of the control, from its left and its middle, that its words and its icon leave bare. */
const SEARCH_COLOURS = [
  ...['msg-search', 'msg-search-scope-current', 'msg-search-suggest'].flatMap((id) => [[id, 0], [id, 4]]),
  ['msg-search-field', 4, -12],
  ['NamedInteger("msg-search-suggest-item", 0)', 4],
  ['NamedInteger("msg-search-suggest-item", 1)', 4],
]
/** Longer than a bubble is wide. */
const LONG = 'on se retrouve ce soir vers vingt et une heures devant la porte du bas, prends ton manteau parce que le vent se lève et que la route est longue jusqu’au phare'
const search = (name, desktop, web) => ({ name, desktop, web, only: true, pairs: SEARCH, colours: SEARCH_COLOURS, close: ['msg-search-close', '.msgsearch .searchclose'] })
const SCREENS = [
  { name: 'messages', desktop: 'rail-dm', web: '#spacerail .sr-dm', pairs: MESSAGES },
  { name: 'home', desktop: 'rail-home', web: '#spacerail .sr-home', pairs: HOME },
  { name: 'server', desktop: 'rail-space-hub', web: '#spacerail [data-space-slug="hub"]', pairs: SERVER, colours: [['text-chan-members', 4]] },
  search('server-search', 'room-head-search', '#roomsearch'),
  { name: 'add-server', desktop: 'rail-add-space', web: '#spacerail .sr-add', pairs: ADD, close: ['add-space-close', '#addspacemodal .asm-close'] },
]
const placeOf = (nodes, id) => {
  const [start, rank] = id.split('*')
  return nodes.filter((n) => n.bounds && (rank || start.endsWith('-') ? n.element?.replace(/^dk\d-/, '').startsWith(start) : n.element === id))[Number(rank ?? 0)]?.bounds
}
/** Of another width, a control holds by its left side or by its right one. */
const near = ({ desktop: a, web: b, wide = TOLERANCE, there = true, drift = TOLERANCE }) => {
  if (!there) return !a && !b
  const off = (of) => Math.abs(of(a) - of(b))
  return !!a && !!b && off((r) => r.width) <= wide && ['y', 'height'].every((k) => off((r) => r[k]) <= TOLERANCE)
    && Math.min(off((r) => r.x), off((r) => r.x + r.width)) <= drift
}

// GIFs and translations are asked of nobody: the server only says it has them.
const TRANSLATES = { ROOFTOP_TRANSLATE_URL: 'http://127.0.0.1:9/v1/chat/completions', ROOFTOP_TRANSLATE_MODEL: 'iso' }
const r = await startDesktop({ serverEnv: { ...TRANSLATES, ...(GIFS ? { ROOFTOP_KLIPY_KEY: 'iso', ROOFTOP_KLIPY_API: 'http://127.0.0.1:9' } : {}) } })
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  // The desktop window opens at 1200 x 780. Zoe owns nothing, as Bureau: Nina, who came first, has the server.
  const view = { width: 1200, height: 780 }
  const nina = await r.person('Nina', view, { stay: true })
  const zoe = await r.person('Zoe', view, { stay: true })
  const { page } = zoe
  const placesOf = async (pairs) => {
    const nodes = await desk.nodes()
    return Promise.all(pairs.map(async ([id, selector, wide, there, drift]) => {
      const box = await page.locator(selector).first().evaluateAll(([e]) => { if (!e?.checkVisibility()) return null; const { x, y, width, height } = e.getBoundingClientRect(); return { x, y, width, height } })
      return { id, wide, there, drift, desktop: placeOf(nodes, id), web: box }
    }))
  }
  const measure = async (screen) => {
    if (screen.desktop) await desk.click(typeof screen.desktop === 'string' ? { id: screen.desktop } : screen.desktop)
    if (screen.web) await page.click(screen.web)
    await page.mouse.move(600, 400)
    await wait(600)
    // A card on either app would be measured, or photographed, over what is under it.
    await Promise.all([cardsGone(page), desk.cardsGone()])
    const places = () => placesOf([...(screen.only ? [] : PAIRS), ...(screen.pairs ?? [])])
    await until(async () => (await places()).every(near), 4000)
    for (const p of await places()) check(`${screen.name}: ${p.id} is ${p.there === false ? 'on neither app' : 'where the desktop app has it'}`, near(p), `desktop ${JSON.stringify(p.desktop)}, web ${JSON.stringify(p.web)}`)
    desk.shot(join(shots, `${screen.name}-desktop.png`))
    await page.screenshot({ path: join(shots, `${screen.name}-web.png`) })
    if (screen.colours) await compareColours(screen)
    if (screen.close === 'Escape') { desk.key('Escape'); await page.keyboard.press('Escape') }
    else if (screen.close) { await desk.click({ id: screen.close[0] }); await page.click(screen.close[1]) }
  }
  /** The same colour on both pictures, at the same place of the control. The desktop's window is somewhere on a black screen. */
  const compareColours = async ({ name, pairs, colours }) => {
    const at = new Map((await placesOf(pairs)).map((p) => [p.id, p]))
    const pictures = {}
    for (const app of ['desktop', 'web']) {
      const { data, info } = await sharp(join(shots, `${name}-${app}.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      const pixel = (left, top) => [...data.subarray((top * info.width + left) * 3, (top * info.width + left) * 3 + 3)]
      const lit = (left, top) => pixel(left, top).some((v) => v > 0)
      let [left, top] = [0, 0]
      while (left < info.width && !lit(left, info.height >> 1)) left++
      while (top < info.height && !lit(info.width >> 1, top)) top++
      pictures[app] = ({ x, y, height }, dx, dy) => pixel(left + Math.round(x) + dx, top + Math.round(y + height / 2) + dy)
    }
    for (const [id, dx, dy = 0, shade = SHADE] of colours) {
      const { desktop, web } = at.get(id)
      const [a, b] = desktop && web ? [pictures.desktop(desktop, dx, dy), pictures.web(web, dx, dy)] : [[], []]
      check(`${name}: ${id} has the desktop app's colour ${dx ? 'inside' : 'on its edge'}`, a.length === 3 && a.every((v, i) => Math.abs(v - b[i]) <= shade), `desktop ${a}, web ${b}`)
    }
  }
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  for (const [id, selector, what] of SITE_ONLY) {
    const here = await page.locator(selector).isVisible(), there = !!placeOf(await desk.nodes(), id)
    console.log(`gap  server: ${what} is on the site only (${selector}); hidden below, so that what stands beside it can be measured`)
    check(`server: ${what} is still the site's alone`, here && !there, `web ${here}, desktop ${there}`)
  }
  const roomTranslate = (shown) => page.evaluate((on) => { document.querySelector('#roomtranslate').style.display = on ? '' : 'none' }, shown)
  await roomTranslate(false)
  for (const screen of SCREENS) await measure(screen)
  // Nina makes both Admin: they open the same settings.
  const rank = (roleIds) => nina.page.evaluate((ids) => { const net = window.__rooftop.net; for (const m of net.members.values()) if (['Bureau', 'Zoe'].includes(m.name)) net.send({ t: 'role', op: 'assign', member: m.id, roleIds: ids }) }, roleIds)
  await rank(['admin'])
  await until(() => page.evaluate(() => [...window.__rooftop.net.members.values()].filter((m) => m.roleIds?.includes('admin')).length >= 2), 8000)
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  const inMenu = await until(async () => { await desk.click({ id: 'space-srv-head' }); const row = await desk.find({ id: 'ms-settings' }, 1500); if (!row) desk.key('Escape'); return row }, 15_000)
  check('an Admin opens the server settings on the desktop', !!inMenu)
  await page.click('#contactbook .cb-srv-head')
  await measure({ name: 'server-settings', desktop: 'ms-settings', web: '.menu button:has-text("Paramètres du serveur"), .menu button:has-text("Server settings")', only: true, pairs: SETTINGS, close: ['so-close', '.ssm-head .asm-close'] })
  await rank([])
  await roomTranslate(true)
  // Nina becomes the friend of both, and both open their conversation with her.
  await r.befriend(nina, zoe)
  await nina.page.evaluate(() => window.__rooftop.home.add('Bureau'))
  await desk.click({ id: 'rail-dm' })
  await desk.click((n) => n.element?.startsWith('acc-'))
  await page.click('#spacerail .sr-dm')
  await measure({ name: 'talk', desktop: (n) => n.element?.startsWith('cb-f-') && n.label.includes('Nina'), web: '#contactbook .cb-friend .cb-friend-go', pairs: TALK })
  await measure(search('talk-search', 'dm-search-btn', '#dmsearchbtn'))
  // What the bar opens, over it: « + », and its board on each of its tabs.
  const over = (name, id, button, pairs, colours) => measure({ name, desktop: id, web: `#say ${button}`, only: true, pairs, colours, close: 'Escape' })
  await over('talk-plus', 'chat-more-btn', '.say-plus', [...PLUS, ...UNDER], [['say-composer-box', 0, 0, EDGE]])
  await over('talk-emoji', 'chat-emoji-btn', '.say-emoji', board('em-search', '#emojifind', ...EMOJI))
  await over('talk-sounds', 'chat-sound-btn', '.say-sound', board('sbx-search', '#soundfind', ...SOUNDS))
  const extra = await page.evaluate(() => ({ closes: document.querySelectorAll('#board .boardtabs > :not([data-board])').length, finds: document.querySelectorAll('#board input.boardfind-gif ~ button').length }))
  check('the board has its tabs, and neither a cross nor a button to search', !extra.closes && !extra.finds, JSON.stringify(extra))
  if (GIFS) await over('talk-gifs', 'chat-gif-btn', '.say-gif', board('gif-search-input', '#gifind'))
  // A few words between them.
  const { home_me: bureau } = await desk.state()
  const tell = (words) => nina.page.evaluate(([ids, text]) => { for (const id of ids) window.__rooftop.home.say(id, text) }, [[bureau, zoe.id], words])
  await tell('coucou')
  await page.locator('#lines .bub', { hasText: 'coucou' }).waitFor()
  await tell(LONG)
  await page.locator('#lines .bub', { hasText: LONG }).waitFor()
  await desk.click({ id: 'room-chat-input' })
  await desk.type('vu')
  await desk.key('Return')
  await page.fill('#sayinput', 'vu')
  await page.press('#sayinput', 'Enter')
  await page.locator('#lines p[data-message].dm-mine .bub').waitFor()
  await measure({ name: 'talk-said', only: true, pairs: [...said('#lines'), ...bar('#say')], colours: [['dm-bubble-wrap-*1', 6], ['dm-bubble-wrap-*2', 6]] })
  // A few words in the Lobby while both are elsewhere: « New » over the first one.
  await nina.page.click('#spacerail [data-space-slug="hub"]')
  await r.openChat(nina, 'Lobby')
  for (const words of ['on est sur la terrasse', LONG, 'à tout de suite']) { await nina.page.fill('#sayinput', words); await nina.page.press('#sayinput', 'Enter'); await wait(300) }
  await roomTranslate(false)
  await measure({ name: 'room-said', desktop: 'rail-space-hub', web: '#spacerail [data-space-slug="hub"]', only: true, pairs: LINES, colours: [['msg-row-*1', 3], ['msg-av-*0', 0]] })
  await roomTranslate(true)
  // Nina and Yan talk in the Lobby: the home shows it, then both join them, then both call Nina.
  const yan = await r.person('Yan', view, { stay: true })
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  await r.talk(nina)
  await r.talk(yan)
  await measure({ name: 'live', desktop: 'rail-home', web: '#spacerail .sr-home', pairs: LIVE })
  // A word from her: her bubble, and its small window over the home, where one writes as in Messages.
  await nina.page.evaluate((id) => { const { home } = window.__rooftop; for (const one of new Set([id, ...home.friends.keys()])) home.say(one, 'coucou') }, zoe.id)
  await page.waitForSelector('#dmdock .dmd-bubble', { timeout: 15_000 })
  await Promise.all([cardsGone(page), desk.cardsGone()])
  await measure({ name: 'bubble', desktop: (n) => /^(Bulle de|Bubble of) /.test(n.label ?? ''), web: '#dmdock .dmd-bubble', only: true, pairs: [...BUBBLE, ...said('#dmdock .lines')] })
  // Its cross: seen, and there to press, only under the mouse.
  const cross = () => page.locator('#dmdock .dmd-x').first().evaluate((one) => { const at = one.getBoundingClientRect(); return { seen: getComputedStyle(one).opacity === '1', pressed: !!document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)?.closest('.dmd-x') } })
  const away = await cross()
  check('bubble: its cross is not there without the mouse', !away.seen && !away.pressed, JSON.stringify(away))
  await page.hover('#dmdock .dmd-bubble')
  const under = await cross()
  const [x] = await placesOf(BUBBLE.filter(([id]) => id.includes('bubble-x')))
  check('bubble: under the mouse, its cross is seen where the desktop app has it', under.seen && under.pressed && near(x), JSON.stringify({ ...under, ...x }))
  // Little said: it stands just over the bar, not under the head.
  await nina.page.evaluate(([ids, text]) => {
    const { home } = window.__rooftop
    for (const id of ids) for (const one of home.talk(id).notes) if (one.text === text) home.unsay(id, one.id)
  }, [[bureau, zoe.id], LONG])
  await page.locator('#dmdock .bub', { hasText: LONG }).waitFor({ state: 'detached' })
  await measure({ name: 'bubble-short', only: true, pairs: [['chat-day-', '#dmdock .lines .day', 3, true, TEXT], ['dm-bubble-wrap-*0', '#dmdock .dm-theirs.opens > .bub', TEXT], ['dm-bubble-wrap-*1', '#dmdock .dm-mine .bub', TEXT]] })
  // Over a room of text, it stands just over the bar.
  await measure({ name: 'bubble-room', desktop: 'rail-space-hub', web: '#spacerail [data-space-slug="hub"]', only: true, pairs: BUBBLE.filter(([id]) => id.includes('dm-dock')), close: ['dm-dock-close-0', '#dmdock .dmd-close'] })
  await r.talk(zoe)
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  await measure({ name: 'room', desktop: (n) => n.element?.startsWith('room-row-') && n.label.includes('vocal'), web: '#contactbook .cb-cat ~ .cb-cat + .cb-room .cb-room-go', pairs: ROOM })
  await measure(search('room-search', 'room-head-search', '#roomsearch'))
  await desk.click({ id: 'udock-leave' })
  await page.click('#leave')
  const talk = '#contactbook .cb-friend .cb-friend-go'
  await page.click('#spacerail .sr-dm')
  await page.click(talk)
  await page.click('#call')
  await desk.click({ id: 'rail-dm' })
  await desk.click((n) => n.element?.startsWith('cb-f-') && n.label.includes('Nina'))
  await measure({ name: 'call', desktop: 'dm-call-btn', web: talk, pairs: CALL })
  const low = await page.evaluate(() => { const box = document.querySelector('#lines').getBoundingClientRect(), last = document.querySelector('#lines > :last-child')?.getBoundingClientRect(); return { box: [box.top, box.bottom], last: last && [last.top, last.bottom] } })
  check('a call: what was said sits just above where one writes', !!low.last && low.box[1] - low.last[1] < 30, JSON.stringify(low))
  await desk.click({ id: 'dm-hangup-btn' })
  for (const one of [zoe, nina, yan]) await one.page.evaluate(() => document.querySelector('#leave').click())
  // Nina, both of them, and a group.
  await nina.page.evaluate(([one, other]) => window.__rooftop.home.group(one, [other], 'Les copains'), [bureau, zoe.id])
  const gid = await until(() => nina.page.evaluate(() => [...window.__rooftop.home.groups.keys()][0]), 8000)
  await until(() => page.evaluate((id) => window.__rooftop.home.groups.has(id), gid), 8000)
  for (const words of ['qui vient ?', LONG]) await nina.page.evaluate(([id, text]) => window.__rooftop.home.say(id, text), [gid, words])
  await desk.click({ id: 'rail-dm' })
  await page.click('#spacerail .sr-dm')
  await measure({ name: 'group-said', desktop: (n) => n.element?.startsWith('cb-g-'), web: '#contactbook .cb-group .cb-friend-go', only: true, pairs: [...GROUP, ...bar('#say')], colours: [['dm-bubble-wrap-*1', 6]] })
  await page.click('#spacerail [data-space-slug="hub"]')
  // A voice room and a text room of the same name: the title follows the one that is open, icon included.
  const drawn = (selector) => page.evaluate((s) => document.querySelector(s)?.innerHTML ?? '', selector)
  await r.openChat({ page }, 'Lobby')
  await wait(400)
  check('a text room shows its # above its messages', (await drawn('#talklabel .roomico')) === (await drawn('#contactbook .cb-room.on .cb-room-ico')))
  const cut = await page.evaluate(() => [...document.querySelectorAll('#contactbook .cb-room-name')].filter((e) => {
    const g = document.createElement('canvas').getContext('2d'), c = getComputedStyle(e)
    g.font = c.font
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = g.measureText('y')
    return e.clientHeight < Math.floor(up + down)
  }).map((e) => `${e.textContent} ${e.clientHeight}px`))
  check('no room name is cut at the foot', !cut.length, cut.join(', '))
  // The home offers a room to make only to whoever may make one; a friend to call, to everyone.
  for (const [one, may] of [[zoe, false], [nina, true]]) {
    await one.page.click('#spacerail [data-space-slug="hub"]')
    await one.page.click('#spacerail .sr-home')
    const card = () => one.page.evaluate(() => ({ friends: document.querySelectorAll('.hv-starter-friend').length, rooms: document.querySelectorAll('.hv-starter:not(.hv-starter-friend)').length, title: document.querySelector('.hv-hero-launch h2')?.textContent ?? '', phone: !document.querySelector('#topnewroom').hidden }))
    await until(async () => (await card()).friends > 0, 5000)
    const seen = await card()
    await one.page.setViewportSize({ width: 390, height: 844 })
    const phone = await until(async () => (await card()).phone === may, 3000)
    check(`${one.name} ${may ? 'has' : 'has no'} « + Salon » on a phone`, !!phone)
    check(`${one.name} ${may ? 'may' : 'may not'} make a room: the home says so`, seen.friends > 0 && (seen.rooms > 0) === may && seen.title.includes('Lance un salon') === may, JSON.stringify(seen))
  }
} finally {
  await r.close()
}
console.log(failures.length ? `\n${failures.length} not iso` : '\nall iso')
process.exit(failures.length ? 1 : 0)
