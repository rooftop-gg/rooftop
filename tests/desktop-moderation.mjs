// The desktop app end to end: a server's owner keeps control from the desktop (moderation, Dec. 2026).
// 1. In the settings' « Rôles » (laid out as the site's), the owner unticks one right of a role in the rights table, saves
//    with the bar fixed at the bottom, and renames the role in « Apparence »; the server applies both.
// 2. The owner sets a voice room's kick to « Modos uniquement »; the server applies it.
// Same throwaway server, Xvfb + lavapipe and Chromium without GPU as tests/desktop-e2e.mjs: needs dist/rooftop-server,
// dist/web and a built rooftop-native (npm run test:desktop builds them), then `node tests/desktop-moderation.mjs`.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const shots = process.env.ROOFTOP_SHOTS ?? join(root, 'dist', 'shots', 'desktop-moderation')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const SEND_MESSAGES = 1 << 4
const r = await startDesktop()
const { desk } = r
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await r.person('Nina')

  // Nina makes Garage and a role « Officier », the desktop comes in by her link, and she hands it the server.
  await nina.page.click('#spacerail .sr-add')
  await until(() => nina.page.isVisible('#addspacemodal #asm-name'), 5000)
  await nina.page.fill('#addspacemodal #asm-name', 'Garage')
  await nina.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await nina.page.click('#addspacemodal .asm-submit')
  const garage = await until(() => nina.page.evaluate(() => { const net = window.__rooftop.net; return net.status === 'online' && net.info?.name === 'Garage' && net.base }), 15_000)
  check('the browser made the server Garage', !!garage, garage)
  await nina.page.evaluate(() => window.__rooftop.net.send({ t: 'role', op: 'create', name: 'Officier', color: '#2E90FF', perms: (1 << 4) | (1 << 8) | (1 << 9) }))
  const officer = await until(() => nina.page.evaluate(() => window.__rooftop.net.roles.find((one) => one.name === 'Officier')))
  check('the role Officier exists, writing ticked', !!officer && (officer.perms & SEND_MESSAGES) !== 0, JSON.stringify(officer))
  const invite = await until(() => nina.page.evaluate(() => window.__rooftop.net.invite), 5000)
  await desk.ask({ op: 'link', url: `${String(garage).replace(/^https?:\/\//, 'rooftop://').replace(/\/$/, '')}/join${invite ? `#i=${encodeURIComponent(invite)}` : ''}` })
  const inGarage = await desk.until((s) => s.space?.replace(/\/$/, '') === String(garage).replace(/\/$/, '') && s.connected === 'Online' && s.channels.some((c) => c.kind === 'voice') && s, 30_000)
  check('the desktop opens Garage from its link', !!inGarage)
  await until(() => nina.page.evaluate((id) => !!window.__rooftop.net.members.get(id), inGarage?.me), 10_000)
  await nina.page.evaluate((id) => window.__rooftop.net.send({ t: 'moderate', op: 'transfer', member: id }), inGarage?.me)
  check('the desktop owns Garage', !!(await until(() => nina.page.evaluate((id) => window.__rooftop.net.members.get(id)?.roleIds?.includes('owner'), inGarage?.me), 10_000)))

  // 1. The owner unticks « Écrire et répondre » of Officier, then renames it, from the desktop.
  // The desktop hears of its new rank a moment later: its server menu then holds the settings.
  await desk.click({ id: `rail-space-${new URL(String(garage)).hostname.split('.')[0]}` })
  const settings = await until(async () => {
    await desk.click({ id: 'space-srv-head' })
    const row = await desk.find({ id: 'ms-settings' }, 2000)
    if (!row) desk.key('Escape')
    return row
  }, 20_000)
  check('the owner\'s menu holds the server settings', !!settings)
  await desk.ask({ op: 'click', node: settings.id })
  // The wheel brings what is clicked into view, as a person scrolls (falls back to XTest if xdotool is absent).
  const hasXdotool = (() => { try { execFileSync('which', ['xdotool'], { stdio: 'ignore' }); return true } catch { return false } })()
  const pointer = (x, y, btn) => {
    if (hasXdotool) {
      execFileSync('xdotool', ['mousemove', String(x), String(y), 'click', String(btn)], { env: { PATH: process.env.PATH, DISPLAY: desk.display } })
      return
    }
    execFileSync('python3', ['-c', `import ctypes, time
c_vp, c_int, c_uint, c_ulong = ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ulong
x11 = ctypes.CDLL('libX11.so.6'); xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]; x11.XOpenDisplay.restype = c_vp
x11.XFlush.argtypes = [c_vp]; x11.XCloseDisplay.argtypes = [c_vp]
xtst.XTestFakeMotionEvent.argtypes = [c_vp, c_int, c_int, c_int, c_ulong]
xtst.XTestFakeButtonEvent.argtypes = [c_vp, c_uint, c_int, c_ulong]
dpy = x11.XOpenDisplay(None)
xtst.XTestFakeMotionEvent(dpy, -1, ${x}, ${y}, 0)
xtst.XTestFakeButtonEvent(dpy, ${btn}, 1, 0)
xtst.XTestFakeButtonEvent(dpy, ${btn}, 0, 0)
x11.XFlush(dpy); time.sleep(0.03); x11.XCloseDisplay(dpy)`], { env: { PATH: process.env.PATH, DISPLAY: desk.display } })
  }
  const wheel = (down) => pointer(720, 520, down ? 5 : 4)
  const top = (n) => { const b = n?.bounds; return b?.origin?.y ?? b?.y ?? b?.y0 }
  const reveal = (id) => until(async () => {
    // A text field shows twice in the tree, once without a place: the one drawn counts.
    const y = top(await desk.find((n) => n.element === id && n.bounds, 2000))
    if (y === undefined) return false
    if (y > 660) { wheel(true); return false }
    if (y < 110) { wheel(false); return false }
    return true
  }, 30_000)
  const press = async (id) => { if (!(await reveal(id))) throw new Error(`${id} never came into view`); return desk.click((n) => n.element === id && n.bounds) }
  await desk.click({ id: 'so-tab-roles' })
  check('« Rôles » opens on « Permissions », in the settings\' window', !!(await desk.find((n) => n.element === 'rl-tab-perms' && n.bounds)))
  check('the owner\'s column is locked', !!(await desk.find({ id: `so-rperm-owner-${SEND_MESSAGES}` })))
  await press(`so-rperm-${officer?.id}-${SEND_MESSAGES}`)
  const bar = await desk.find((n) => n.element === 'so-rights-save' && n.bounds)
  check('the click waits for « Enregistrer », in a bar at the bottom', !!bar && top(bar) > 600 && (await nina.page.evaluate((id) => window.__rooftop.net.roles.find((one) => one.id === id)?.perms, officer?.id)) === officer?.perms, JSON.stringify(bar?.bounds))
  for (let i = 0; i < 4; i++) wheel(false)
  await wait(400)
  desk.shot(join(shots, 'bureau-tableau-roles.png'))
  // The bar stays where it is while the table scrolls: no wheel needed.
  await desk.click((n) => n.element === 'so-rights-save' && n.bounds)
  const unticked = await until(() => nina.page.evaluate(({ id, was }) => { const p = window.__rooftop.net.roles.find((one) => one.id === id)?.perms; return p !== was && p }, { id: officer?.id, was: officer?.perms }), 10_000)
  check('the server took the right away', unticked !== undefined && (unticked & SEND_MESSAGES) === 0 && unticked === (officer.perms & ~SEND_MESSAGES), String(unticked))
  check('the bar goes once saved', !!(await until(async () => !(await desk.find({ id: 'so-rights-save' }, 300)), 5000)))
  await press(`rl-row-${officer?.id}`)
  await press('rl-tab-look')
  await press('so-rname-in')
  desk.key('ctrl+a')
  desk.type('Capitaine')
  await wait(200)
  await press(`so-rname-${officer?.id}`)
  check('the server renamed the role', !!(await until(() => nina.page.evaluate((id) => window.__rooftop.net.roles.find((one) => one.id === id)?.name === 'Capitaine', officer?.id), 10_000)))
  desk.shot(join(shots, 'role-look.png'))

  // 1b. From « Rôles › Membres », the owner searches Nina, demotes her from Admin, promotes her back, and verifies Owner stays read-only.
  const ninaId = await nina.page.evaluate(() => window.__rooftop.net.me)
  const hadAdmin = await nina.page.evaluate((id) => Boolean(window.__rooftop.net.members.get(id)?.roleIds?.includes('admin')), ninaId)
  await press('rl-row-admin')
  await press('rl-tab-members')
  await press('rl-member-search')
  desk.key('ctrl+a')
  desk.type('Nina')
  await wait(250)
  await press(`rl-member-toggle-${ninaId}`)
  check('first toggle flips Nina Admin role on the server', !!(await until(() => nina.page.evaluate(({ id, want }) => Boolean(window.__rooftop.net.members.get(id)?.roleIds?.includes('admin')) === want, { id: ninaId, want: !hadAdmin }), 10_000)))
  await press(`rl-member-toggle-${ninaId}`)
  check('second toggle restores Nina Admin role on the server', !!(await until(() => nina.page.evaluate(({ id, want }) => Boolean(window.__rooftop.net.members.get(id)?.roleIds?.includes('admin')) === want, { id: ninaId, want: hadAdmin }), 10_000)))
  if (!hadAdmin) {
    await press(`rl-member-toggle-${ninaId}`)
    await until(() => nina.page.evaluate((id) => Boolean(window.__rooftop.net.members.get(id)?.roleIds?.includes('admin')), ninaId), 10_000)
  }
  desk.shot(join(shots, 'role-members-admin.png'))
  await press('rl-row-owner')
  await press('rl-tab-members')
  check('the Owner role Membres tab stays read-only with no search or toggle', !!(await desk.find((n) => n.element === 'rl-tab-members' && n.bounds, 2000)) && !(await desk.find({ id: 'rl-member-search' }, 400)) && !(await desk.find({ id: `rl-member-toggle-${ninaId}` }, 400)))

  // 1b2. « Membres » in the same window: a line opens, the name is changed there, « Rôles » goes to that person's roles.
  await desk.click({ id: 'so-tab-members' })
  await press('so-member-search')
  desk.key('ctrl+a')
  desk.type('Nina')
  await desk.click((n) => n.element === `so-member-${ninaId}` && n.bounds)
  await press('em-name-in')
  desk.key('ctrl+a')
  desk.type('Nina B')
  await wait(200)
  desk.shot(join(shots, 'members-line.png'))
  await press('em-save')
  check('the name typed on her line is the server\'s', !!(await until(() => nina.page.evaluate((id) => window.__rooftop.net.members.get(id)?.name === 'Nina B', ninaId), 10_000)))
  await desk.click((n) => n.element === `so-member-${ninaId}` && n.bounds)
  await press('so-member-transfer')
  check('handing the server over asks first', !!(await desk.find((n) => n.element === 'so-member-transfer' && /Confirm/.test(n.label ?? ''), 3000)) && !(await nina.page.evaluate((id) => window.__rooftop.net.members.get(id)?.admin === true, ninaId)))
  await press('so-member-roles')
  check('« Rôles » opens that person\'s roles in the same window', !!(await desk.find((n) => n.element === 'rl-member-search' && n.bounds, 3000)) && !!(await desk.find({ id: 'so-tab-roles' }, 1000)))
  await desk.click({ id: 'so-close' })

  // 1c. Member menu shows a single Roles › cascading side-flyout submenu (no duplicate Make/Remove mod) that stays open while toggling.
  // A click opens their card, a right click their menu. The 1200 x 780 window sits in the middle of the 1440 x 900 screen.
  const line = (await desk.find((n) => n.element === `mem-row-${ninaId}` && n.bounds)).bounds
  pointer(Math.round(120 + line.x + line.width / 2), Math.round(60 + line.y + line.height / 2), 3)
  const rolesRow = await desk.find((n) => n.element === 'mm-roles' && n.bounds, 5000)
  check('member menu exposes clean Roles › submenu', !!rolesRow)
  check('duplicate Make/Remove mod row is absent when Roles submenu is present', !(await desk.find({ id: 'mm-toggle-mod' }, 300)))
  desk.shot(join(shots, 'member-menu-roles.png'))
  await desk.ask({ op: 'click', node: rolesRow.id })
  const modSwitch = await desk.find((n) => n.element === `mm-role-${ninaId}-mod` && n.bounds, 5000)
  const parentStillOpen = await desk.find((n) => n.element === 'mm-roles' && n.bounds, 2000)
  const sideBySide = !!(modSwitch?.bounds && parentStillOpen?.bounds && (
    modSwitch.bounds.x >= parentStillOpen.bounds.x + parentStillOpen.bounds.width - 2 ||
    modSwitch.bounds.x + modSwitch.bounds.width <= parentStillOpen.bounds.x + 2
  ))
  check('Roles submenu opens as a cascading side flyout beside the parent menu', !!(modSwitch && parentStillOpen && sideBySide), JSON.stringify({ parent: parentStillOpen?.bounds, sub: modSwitch?.bounds }))
  desk.shot(join(shots, 'member-roles-submenu-before.png'))
  await desk.ask({ op: 'click', node: modSwitch.id })
  check('toggling Moderator in Roles submenu updates the server', !!(await until(() => nina.page.evaluate((id) => Boolean(window.__rooftop.net.members.get(id)?.roleIds?.includes('mod')), ninaId), 10_000)))
  check('Roles submenu and parent menu stay open after toggle', !!(await desk.find((n) => n.element === `mm-role-${ninaId}-mod` && n.bounds, 2000)) && !!(await desk.find((n) => n.element === 'mm-roles' && n.bounds, 2000)))
  desk.shot(join(shots, 'member-roles-submenu-after.png'))
  const modSwitchAgain = await desk.find((n) => n.element === `mm-role-${ninaId}-mod` && n.bounds, 5000)
  await desk.ask({ op: 'click', node: modSwitchAgain.id })
  check('second toggle removes Moderator from Nina', !!(await until(() => nina.page.evaluate((id) => !window.__rooftop.net.members.get(id)?.roleIds?.includes('mod'), ninaId), 10_000)))
  // First Escape closes only the side flyout; second Escape closes the parent menu.
  desk.key('Escape')
  await wait(150)
  check('first Escape closes only the cascading flyout while keeping parent menu open', !(await desk.find({ id: `mm-role-${ninaId}-mod` }, 300)) && !!(await desk.find({ id: 'mm-roles' }, 1000)))
  desk.key('Escape')
  await wait(150)
  check('second Escape closes the parent menu cleanly', !(await desk.find({ id: 'mm-roles' }, 300)))

  // 2. The owner sets the voice room's kick to « Modos uniquement ».
  const voice = inGarage?.channels.find((c) => c.kind === 'voice')
  await desk.click({ id: `room-row-${voice?.id}` })
  await desk.until((s) => s.room === voice?.id)
  await desk.click({ id: 'room-head-settings' })
  await desk.click({ id: 'rs-kick-mods' })
  check('the room\'s kick is mods-only on the server', !!(await until(() => nina.page.evaluate((id) => window.__rooftop.net.channels.find((one) => one.id === id)?.modKickOnly === true, voice?.id), 10_000)))
  desk.shot(join(shots, 'bureau-kick-modos.png'))
} catch (error) {
  check('the run went to its end', false, error.stack)
  console.log(desk.log().slice(-3000))
} finally {
  desk.shot(join(shots, 'last.png'))
  await r.close()
}
console.log(failures.length ? `\n${failures.length} FAIL: ${failures.join(' · ')}` : '\nall ok')
process.exit(failures.length ? 1 : 0)
