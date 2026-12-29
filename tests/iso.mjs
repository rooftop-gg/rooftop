// The web app against the desktop app, the reference: the same screens side by side, measured to the pixel.
// `npm run test:iso` builds both. Pictures of both go to dist/shots/iso, to see what the numbers say.
// To hold one more control: add its pair to PAIRS (or to a screen's own pairs), bring the web to the desktop's place, push.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'iso')
mkdirSync(shots, { recursive: true })
const TOLERANCE = 0.5 // px: a browser may land between two pixels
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
const HOME = [
  ['pr-invite', '#homeview .hv-story-invite'],
  ...dock('#homedock'),
]
/** A server open on its first text room, where one arrives: its head, its card, its list, and the head of the room. */
const SERVER = [
  ['space-srv-head', '#contactbook .cb-srv-head'],
  ['space-srv-invite', '#contactbook .cb-srv-acts .cb-srv-act:not(#spacename)'],
  ['server-card-body', '#contactbook .srv-card-body'],
  ['cat-text-head', '#contactbook .cb-cat'],
  ['cat-text-toggle', '#contactbook .cb-cat .cb-cat-toggle', TEXT],
  ['room-row-*0', '#contactbook .cb-room.on'],
  ['room-more-*0', '#contactbook .cb-room.on .cb-room-more'],
  ['cat-voice-head', '#contactbook .cb-cat ~ .cb-cat'],
  ['room-row-*1', '#contactbook .cb-cat ~ .cb-cat + .cb-room'],
  ['text-chan-head', '.talkhead'],
  ['room-invite-btn', '#roominvite'],
  ['room-head-fav', '#roomfav'],
  ['room-head-pins', '#roompins'],
  ['room-head-settings', '#roomsettings'],
  ['text-chan-members', '#membersbtn'],
  ['chat-empty-title', '#emptyroom h2'],
  ['say-composer-box', '#say'],
  ['chat-style-btn', '#stylebutton'],
  ['chat-gif-btn', '#gifbutton'],
  ['chat-emoji-btn', '#emojibutton'],
  ['chat-voice-note', '#voicenotebtn'],
  ['chat-attach-btn', '#attach'],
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
  ...dock('#contactbook'),
]
/** A conversation: its line in the column, its head, and where one writes. */
const TALK = [
  ['cb-new-group-btn', '#contactbook .cb-newgroup-btn'],
  ['cb-add-friend-toggle', '#contactbook .cb-addfriend-btn'],
  ['msg-sort-recent', '#contactbook .cb-sort-btn'],
  ['msg-sort-presence', '#contactbook .cb-sort-btn + .cb-sort-btn'],
  ['cb-f-*0', '#contactbook .cb-friend .cb-friend-go'],
  ['dm-header-trigger', '#talklabel', TEXT],
  ['dm-invite-room-btn', '#dminvite', TEXT],
  ['dm-call-btn', '#call', TEXT],
  ['dm-search-btn', '#dmsearchbtn'],
  ['dm-pins-btn', '#dmpinsbtn'],
  ['dm-info-toggle-btn', '#dminfobtn'],
  ['chat-empty-title', '#emptyroom h2'],
  ['say-composer-box', '#say'],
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
  ['dm-header-trigger', '#talklabel', TEXT],
  ['dm-hangup-btn', '#call', TEXT],
  ['dm-search-btn', '#dmsearchbtn'],
  ['dm-pins-btn', '#dmpinsbtn'],
  ['seat-*0', '#callstrip .seat'],
  ['say-composer-box', '#say', 1],
  ['chat-attach-btn', '#attach'],
  ['chat-voice-note', '#voicenotebtn'],
  ['chat-style-btn', '#stylebutton'],
  ['chat-gif-btn', '#gifbutton'],
  ['chat-wizz-btn', '#wizz'],
  ...VOICE,
  ...dock('#contactbook'),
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
const SCREENS = [
  { name: 'messages', desktop: 'rail-dm', web: '#spacerail .sr-dm', pairs: MESSAGES },
  { name: 'home', desktop: 'rail-home', web: '#spacerail .sr-home', pairs: HOME },
  { name: 'server', desktop: 'rail-space-hub', web: '#spacerail [data-space-slug="hub"]', pairs: SERVER },
  { name: 'add-server', desktop: 'rail-add-space', web: '#spacerail .sr-add', pairs: ADD, close: ['add-space-close', '#addspacemodal .asm-close'] },
]
const placeOf = (nodes, id) => {
  const [start, rank] = id.split('*')
  return nodes.filter((n) => rank ? n.element?.startsWith(start) : n.element === id)[Number(rank ?? 0)]?.bounds
}
/** Of another width, a control holds by its left side or by its right one. */
const near = ({ desktop: a, web: b, wide = TOLERANCE }) => {
  const off = (of) => Math.abs(of(a) - of(b))
  return !!a && !!b && off((r) => r.width) <= wide && ['y', 'height'].every((k) => off((r) => r[k]) <= TOLERANCE)
    && Math.min(off((r) => r.x), off((r) => r.x + r.width)) <= TOLERANCE
}

const r = await startDesktop()
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  // The desktop window opens at 1200 x 780. Zoe owns nothing, as Bureau: Nina, who came first, has the server.
  const view = { width: 1200, height: 780 }
  const nina = await r.person('Nina', view, { stay: true })
  const zoe = await r.person('Zoe', view, { stay: true })
  const { page } = zoe
  const measure = async (screen) => {
    await desk.click(typeof screen.desktop === 'string' ? { id: screen.desktop } : screen.desktop)
    await page.click(screen.web)
    await page.mouse.move(600, 400)
    await wait(600)
    const places = async () => {
      const nodes = await desk.nodes()
      return Promise.all([...(screen.only ? [] : PAIRS), ...(screen.pairs ?? [])].map(async ([id, selector, wide]) => {
        const box = await page.evaluate((s) => { const e = document.querySelector(s); if (!e?.checkVisibility()) return null; const { x, y, width, height } = e.getBoundingClientRect(); return { x, y, width, height } }, selector)
        return { id, wide, desktop: placeOf(nodes, id), web: box }
      }))
    }
    await until(async () => (await places()).every(near), 4000)
    for (const p of await places()) check(`${screen.name}: ${p.id} is where the desktop app has it`, near(p), `desktop ${JSON.stringify(p.desktop)}, web ${JSON.stringify(p.web)}`)
    desk.shot(join(shots, `${screen.name}-desktop.png`))
    await page.screenshot({ path: join(shots, `${screen.name}-web.png`) })
    if (screen.close) { await desk.click({ id: screen.close[0] }); await page.click(screen.close[1]) }
  }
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
  // Nina becomes the friend of both, and both open their conversation with her.
  await r.befriend(nina, zoe)
  await nina.page.evaluate(() => window.__rooftop.home.add('Bureau'))
  await desk.click({ id: 'rail-dm' })
  await desk.click((n) => n.element?.startsWith('acc-'))
  await page.click('#spacerail .sr-dm')
  await measure({ name: 'talk', desktop: (n) => n.element?.startsWith('cb-f-') && n.label.includes('Nina'), web: '#contactbook .cb-friend .cb-friend-go', pairs: TALK })
  // Nina and Yan talk in the Lobby: the home shows it, then both join them, then both call Nina.
  const yan = await r.person('Yan', view, { stay: true })
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  await r.talk(nina)
  await r.talk(yan)
  await measure({ name: 'live', desktop: 'rail-home', web: '#spacerail .sr-home', pairs: LIVE })
  await r.talk(zoe)
  await desk.click({ id: 'rail-space-hub' })
  await page.click('#spacerail [data-space-slug="hub"]')
  await measure({ name: 'room', desktop: (n) => n.element?.startsWith('room-row-') && n.label.includes('vocal'), web: '#contactbook .cb-cat ~ .cb-cat + .cb-room .cb-room-go', pairs: ROOM })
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
