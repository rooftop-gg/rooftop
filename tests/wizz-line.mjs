// A wizz in a room's call is sent directly from the voice dock (never hidden behind a voice chat panel)
// and shakes the peers with a toast notification, without creating a ghost text channel or writing to text chat.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop()
try {
  const ada = await r.person('Ada')
  const ben = await r.person('Ben')
  await r.befriend(ada, ben)
  const room = process.env.WIZZ_ROOM ?? 'Donjon'
  if (room !== 'Lobby') {
    await ada.page.evaluate((name) => window.__rooftop.net.send({ t: 'channel', op: 'create', name, kind: 'voice', ephemeral: false }), room)
    await until(() => ada.page.evaluate((name) => window.__rooftop.net.channels.some((c) => c.kind === 'voice' && c.name === name), room))
    check('creating a voice room never creates a ghost text channel', await ada.page.evaluate((name) => !window.__rooftop.net.channels.some((c) => c.kind === 'text' && c.name === name), room))
  }
  for (const one of [ada, ben]) {
    await one.page.evaluate(() => { document.querySelector('#firstlaunchmodal')?.remove() })
    await r.talk(one, room)
    await one.page.locator('.udock-return:visible').first().click()
    await until(() => one.page.isVisible('#roomstage'), 5000)
  }

  // Voice rooms show their own title, zero embedded text chat, and expose a direct Wizz button in the voice dock.
  check('voice room header shows room name, hides embedded text chat, and exposes direct Wizz button', await ada.page.evaluate((expected) => {
    const win = document.querySelector('#win')
    const title = document.querySelector('#talklabel')?.textContent?.trim() ?? ''
    const wizzDock = [...document.querySelectorAll('[data-feature="dock.wizz"]')].find((el) => el.checkVisibility({ checkVisibilityCSS: true }))
    return title === expected && !!win?.classList.contains('chat-closed') && !!wizzDock && !wizzDock.disabled
  }, room))

  // Click direct Wizz button in Ada's voice dock -> Ben sees the toast and no text message is written.
  await ada.page.locator('[data-feature="dock.wizz"]:visible').first().click()
  const benToast = await until(() => ben.page.evaluate(() => {
    const txt = document.querySelector('#toaststack')?.textContent ?? ''
    return /Ada a envoyé un wizz|Ada sent a wizz/i.test(txt) ? txt : ''
  }), 8000)
  check('peer receives visible wizz toast notification', !!benToast, JSON.stringify(benToast))

  // Open standalone #Lobby text channel for both Ada and Ben: zero wizz messages leaked into text chat,
  // and direct Wizz stays visible in the bottom-left voice dock (enabled for Ben who hasn't hit the 10s cooldown)!
  await r.openChat(ada, 'Lobby')
  await r.openChat(ben, 'Lobby')
  await wait(300)
  check('no wizz line written into standalone text channel', await ada.page.evaluate(() => document.querySelectorAll('#lines .wizzline').length === 0))
  check('direct Wizz button remains visible and usable in bottom-left voice dock while viewing a text channel', await ben.page.evaluate(() => {
    const btn = document.querySelector('#contactbook .udock-wizz')
    return !!btn && btn.checkVisibility({ checkVisibilityCSS: true }) && !btn.disabled
  }))

  // Owner server deletion flow: shared Rooftop hub is NEVER deletable; a newly created server IS deletable via armed 2-click Danger Zone button.
  check('shared Rooftop hub never advertises removable', await ada.page.evaluate(() => window.__rooftop.net.info?.removable !== true))
  await ada.page.click('#spacerail .sr-add')
  await ada.page.fill('#addspacemodal #asm-name', 'TempLab')
  await ada.page.click('#addspacemodal .asm-submit')
  await until(() => ada.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'TempLab'), 15_000)
  const tempBase = await ada.page.evaluate(() => window.__rooftop.net.base)
  check('newly created hosted server advertises removable: true', await ada.page.evaluate(() => window.__rooftop.net.info?.removable === true))
  await ada.page.click('#spacename')
  const openSettings = ada.page.locator('#menu button', { hasText: /Paramètres du serveur|Server settings/i }).first()
  await openSettings.waitFor({ state: 'visible', timeout: 5000 })
  await openSettings.click()
  await ada.page.click('#ssm-tab-danger')
  await ada.page.waitForSelector('.ssm-delete-btn', { state: 'visible', timeout: 5000 })
  // Armed 2-click safety: first click arms confirmation (.sure), second click deletes server cleanly.
  await ada.page.click('.ssm-delete-btn')
  await ada.page.waitForSelector('.ssm-delete-btn.sure', { state: 'visible', timeout: 3000 })
  await ada.page.click('.ssm-delete-btn.sure')
  const gone = await until(() => ada.page.evaluate(() => window.__rooftop.net.info?.name !== 'TempLab'), 8000)
  const goneStatus = (await fetch(`${tempBase}/api/info`)).status
  check('owner deletes server via 2-click Danger Zone and disconnects cleanly', !!gone && goneStatus === 410, `status=${goneStatus}`)

  for (const one of r.people) check(`${one.name}: no page error`, !one.errors.length, one.errors.join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
console.log('\nall ok')
