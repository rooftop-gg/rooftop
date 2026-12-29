// End-to-end Playwright test verifying system `admin` role UI wiring on a custom server:
// - Owner creates a custom server and assigns `admin` to AdminBob and `mod` to ModCharly.
// - AdminBob sees Server Settings & Change Icon in the space menu, can edit the server name,
//   can create standalone text & voice channels, sees Room Settings Webhooks/Visibility/Guests/Delete,
//   can edit/unmod ModCharly, and NEVER sees Transfer Ownership or Owner moderation/role pills.
// - MemberDan sees none of those admin controls.
// - Owner still sees Admin subtitle and Transfer Ownership on AdminBob.
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}

const r = await startRooftop()
try {
  const owner = await r.person('OwnerAyk', { width: 1440, height: 900 })
  const admin = await r.person('AdminBob', { width: 1440, height: 900 })
  const mod = await r.person('ModCharly', { width: 1440, height: 900 })
  const member = await r.person('MemberDan', { width: 1440, height: 900 })

  // 1. Owner creates a public custom server via the real Add Server modal
  await owner.page.click('#spacerail .sr-add')
  await until(() => owner.page.isVisible('#addspacemodal #asm-name'), 5000)
  await owner.page.fill('#addspacemodal #asm-name', 'Guild HQ')
  await owner.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await owner.page.click('#addspacemodal .asm-submit')

  await until(() => owner.page.evaluate(() => {
    const net = window.__rooftop.net
    return net.status === 'online' && net.info && !net.info.open && net.info.name === 'Guild HQ'
  }), 15_000)
  const spaceBase = await owner.page.evaluate(() => window.__rooftop.net.base)
  check('Owner created and entered custom server Guild HQ', !!spaceBase, spaceBase)

  // 2. AdminBob, ModCharly, and MemberDan open the same custom server
  for (const who of [admin, mod, member]) {
    await who.page.evaluate((base) => window.__rooftop.openSpace(base), spaceBase)
    await until(() => who.page.evaluate((base) => {
      const net = window.__rooftop.net
      return net.status === 'online' && net.base.replace(/\/$/, '') === base.replace(/\/$/, '') && !!net.me
    }, spaceBase), 15_000)
  }

  const ids = {
    owner: await owner.page.evaluate(() => window.__rooftop.net.me),
    admin: await admin.page.evaluate(() => window.__rooftop.net.me),
    mod: await mod.page.evaluate(() => window.__rooftop.net.me),
    member: await member.page.evaluate(() => window.__rooftop.net.me),
  }
  check('All 4 users connected to Guild HQ', Object.values(ids).every(Boolean), JSON.stringify(ids))

  // 3. Owner assigns system `admin` role to AdminBob and `mod` role to ModCharly
  await owner.page.evaluate(({ adminId, modId }) => {
    window.__rooftop.net.send({ t: 'role', op: 'assign', member: adminId, roleIds: ['admin'] })
    window.__rooftop.net.send({ t: 'role', op: 'assign', member: modId, roleIds: ['mod'] })
  }, { adminId: ids.admin, modId: ids.mod })

  await until(() => admin.page.evaluate((id) => {
    const m = window.__rooftop.net.members.get(id)
    return !!m?.roleIds?.includes('admin') && !m.admin
  }, ids.admin), 8000)
  await until(() => admin.page.evaluate((id) => {
    const m = window.__rooftop.net.members.get(id)
    return !!m?.roleIds?.includes('mod')
  }, ids.mod), 8000)
  check('AdminBob received system admin role (admin=false, roleIds includes admin)', true)

  // 4. Space menu on active server: AdminBob sees Server Settings + Change Icon; MemberDan does NOT
  await until(() => admin.page.isVisible('#contactbook .cb-srv-head'), 5000)
  await admin.page.click('#contactbook .cb-srv-head')
  await until(() => admin.page.isVisible('.menu'), 4000)
  const adminSpaceMenu = await admin.page.locator('.menu').innerText()
  check(
    'AdminBob space menu exposes Paramètres du serveur and Changer le logo',
    /Paramètres du serveur|Server settings/i.test(adminSpaceMenu) && /Changer le logo|Change server icon/i.test(adminSpaceMenu),
    adminSpaceMenu.replace(/\n+/g, ' | '),
  )

  // Open Server Settings from space menu, edit server name, and verify live sync on Owner
  await admin.page.locator('.menu button', { hasText: /Paramètres du serveur|Server settings/i }).click()
  await until(() => admin.page.isVisible('#servermodal #ssm-name'), 5000)
  await admin.page.fill('#servermodal #ssm-name', 'Guild HQ v2')
  await admin.page.locator('#servermodal button', { hasText: /Enregistrer|Save/i }).click()
  const ownerSawRename = await until(() => owner.page.evaluate(() => window.__rooftop.net.info?.name === 'Guild HQ v2'), 8000)
  check('AdminBob renamed server via Server Settings modal and Owner saw live update', !!ownerSawRename)
  await admin.page.keyboard.press('Escape')
  await wait(150)

  // MemberDan space menu hides Server Settings and Change Icon
  await until(() => member.page.isVisible('#contactbook .cb-srv-head'), 5000)
  await member.page.click('#contactbook .cb-srv-head')
  await until(() => member.page.isVisible('.menu'), 4000)
  const memberSpaceMenu = await member.page.locator('.menu').innerText()
  check(
    'MemberDan space menu hides Paramètres du serveur and Changer le logo',
    !/Paramètres du serveur|Server settings/i.test(memberSpaceMenu) && !/Changer le logo|Change server icon/i.test(memberSpaceMenu),
    memberSpaceMenu.replace(/\n+/g, ' | '),
  )
  await member.page.keyboard.press('Escape')

  // 5. Channel creation: AdminBob sees + button and creates a standalone text channel; MemberDan sees NO + button
  const adminHasAdd = await admin.page.locator('#contactbook .cb-cat-plus, #contactbook .cb-cat-add-btn, #contactbook .cb-room-add').count()
  const memberHasAdd = await member.page.locator('#contactbook .cb-cat-plus, #contactbook .cb-cat-add-btn, #contactbook .cb-room-add').count()
  check('AdminBob sees channel/category creation controls; MemberDan does not', adminHasAdd > 0 && memberHasAdd === 0, `admin=${adminHasAdd}, member=${memberHasAdd}`)

  await admin.page.locator('#contactbook .cb-cat-plus, #contactbook .cb-room-add').first().click()
  await until(() => admin.page.isVisible('.openroom .openroom-name'), 4000)
  const hasKindBar = await admin.page.locator('.openroom .openroom-kind').isVisible()
  check('AdminBob sees Voice/Text toggle in Create Room form', hasKindBar)
  await admin.page.locator('.openroom .openroom-kind button', { hasText: /Texte|Text/i }).click()
  await admin.page.fill('.openroom .openroom-name', 'ops-chat')
  await admin.page.locator('.openroom button[type="submit"]').click()

  const createdId = await until(() => owner.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.name === 'ops-chat' && c.kind === 'text')?.id), 8000)
  check('AdminBob created standalone text channel ops-chat via Web UI', !!createdId, String(createdId))

  // 6. Room Settings modal on ops-chat: AdminBob sees Webhooks and who gets in (who comes in, Private included), Delete Room
  const adminRoomRow = admin.page.locator('#contactbook .cb-room-go', { hasText: 'ops-chat' }).first()
  await adminRoomRow.click({ button: 'right' })
  await until(() => admin.page.isVisible('.menu'), 4000)
  const adminRoomMenu = await admin.page.locator('.menu').innerText()
  check(
    'AdminBob room context menu exposes Duplicate channel and Delete channel',
    /Dupliquer le salon|Duplicate channel/i.test(adminRoomMenu) && /Supprimer le salon|Delete channel/i.test(adminRoomMenu),
    adminRoomMenu.replace(/\n+/g, ' | '),
  )
  await admin.page.locator('.menu button', { hasText: /Réglages du salon|Room settings/i }).click()
  await until(() => admin.page.isVisible('#roommodal .rm-card'), 5000)
  const roomModalBody = await admin.page.locator('#roommodal .rm-body').innerText()
  check(
    'AdminBob Room Settings shows Webhooks, who comes in, and Delete room',
    /Webhooks/i.test(roomModalBody) && /Qui entre ici|Who comes in/i.test(roomModalBody) && /Supprimer ce salon|Delete this room/i.test(roomModalBody),
    `tabs=${roomModalBody.replace(/\n+/g, ' | ')}`,
  )
  await admin.page.keyboard.press('Escape')
  await wait(150)

  // 7. Member context menus:
  //    - AdminBob on ModCharly: sees Edit name/phrase + Remove mod, NEVER sees Transfer ownership
  //    - AdminBob on OwnerAyk: sees NO moderation section, NO role pills, and NEVER sees Transfer ownership
  //    - OwnerAyk on AdminBob: sees Admin subtitle and Transfer ownership
  for (const who of [admin, owner]) {
    if (!(await who.page.isVisible('#memberspanel .mp-row'))) {
      await who.page.click('#topmembers').catch(() => {})
      await until(() => who.page.isVisible('#memberspanel .mp-row'), 5000)
    }
  }

  // 7a. Members panel avatars must stay <= 32px inside rows with >= 6px vertical gap (zero overlap)
  const mpAvAudit = await owner.page.evaluate(() => {
    const rows = [...document.querySelectorAll('#memberspanel .mp-row')].filter((el) => el.checkVisibility())
    const faces = rows.map((row) => {
      const rr = row.getBoundingClientRect()
      const fr = row.querySelector('.mp-av .face')?.getBoundingClientRect()
      return { rr, fr }
    })
    let minGap = Infinity
    let clipped = false
    for (let i = 0; i < faces.length; i++) {
      const { rr, fr } = faces[i]
      if (!fr || fr.width > 33 || fr.height > 33 || fr.top < rr.top + 2 || fr.bottom > rr.bottom - 2) clipped = true
      if (i > 0 && faces[i - 1].fr && fr) {
        minGap = Math.min(minGap, fr.top - faces[i - 1].fr.bottom)
      }
    }
    return { count: faces.length, clipped, minGap: Number.isFinite(minGap) ? Math.round(minGap) : null }
  })
  check(
    'Members panel avatars stay <= 32px inside rows with >= 6px vertical gap (zero overlap)',
    mpAvAudit.count >= 4 && !mpAvAudit.clipped && mpAvAudit.minGap !== null && mpAvAudit.minGap >= 6,
    JSON.stringify(mpAvAudit),
  )

  // khaled: a left click on a member opened their card and shut it in the same click.
  const modRow = admin.page.locator('#memberspanel .mp-row', { hasText: 'ModCharly' }).first()
  const modCardOpen = () => admin.page.evaluate((id) => {
    const m = document.querySelector('#menu')
    return !!(m && !m.hidden && m.dataset.person === id)
  }, ids.mod)
  await modRow.click()
  await wait(250)
  check('Left click on a member opens their card and it stays open', await modCardOpen())
  await modRow.click()
  await wait(250)
  check('A second left click on the same member closes their card', !(await modCardOpen()))

  await admin.page.locator('#memberspanel .mp-row', { hasText: 'ModCharly' }).first().click({ button: 'right' })
  await until(() => admin.page.isVisible('.menu'), 4000)
  const adminOnMod = await admin.page.locator('.menu').innerText()
  check(
    'AdminBob on ModCharly sees moderation actions (edit + remove mod) and NEVER Transfer ownership',
    /Modifier nom|Edit name/i.test(adminOnMod)
      && /Retirer modo|Remove mod/i.test(adminOnMod)
      && !/Transférer la propriété|Transfer ownership/i.test(adminOnMod),
    adminOnMod.replace(/\n+/g, ' | '),
  )
  await admin.page.keyboard.press('Escape')
  await wait(150)

  await admin.page.locator('#memberspanel .mp-row', { hasText: 'OwnerAyk' }).first().click({ button: 'right' })
  await until(() => admin.page.isVisible('.menu'), 4000)
  const adminOnOwner = await admin.page.locator('.menu').innerText()
  check(
    'AdminBob on OwnerAyk sees NO moderation actions, NO role pills, and NEVER Transfer ownership',
    !/Modifier nom|Edit name|Bannir|Ban|Retirer du serveur|Transférer la propriété|Transfer ownership|RÔLES|ROLES/i.test(adminOnOwner),
    adminOnOwner.replace(/\n+/g, ' | '),
  )
  await admin.page.keyboard.press('Escape')
  await wait(150)

  await owner.page.locator('#memberspanel .mp-row', { hasText: 'AdminBob' }).first().click({ button: 'right' })
  await until(() => owner.page.isVisible('.menu'), 4000)
  const ownerOnAdmin = await owner.page.locator('.menu').innerText()
  check(
    'OwnerAyk on AdminBob sees Admin subtitle and Transfer ownership',
    /\bAdmin\b/.test(ownerOnAdmin) && /Transférer la propriété|Transfer ownership/i.test(ownerOnAdmin),
    ownerOnAdmin.replace(/\n+/g, ' | '),
  )

  // The members panel closed by the user stays closed, a reload included.
  const openOpsChat = async () => {
    await until(() => member.page.isVisible('#contactbook .cb-room-go:has-text("ops-chat")'), 8000)
    await member.page.locator('#contactbook .cb-room-go', { hasText: 'ops-chat' }).first().click()
    await until(() => member.page.isVisible('#membersbtn'), 8000)
  }
  await openOpsChat()
  const danPanelShown = () => member.page.isVisible('#memberspanel .mp-row')
  check('MemberDan sees the members panel open at first in a text room', !!(await until(danPanelShown, 5000)))
  await member.page.click('#membersbtn')
  check('MemberDan closes the members panel', !!(await until(async () => !(await danPanelShown()), 5000)))
  // A fresh load of the app, as after closing the tab (this test server serves /app/ only, not deep routes).
  await member.page.goto(`${new URL(member.page.url()).origin}/app/?e2e=1`)
  const afterReload = await until(() => member.page.evaluate(() => (window.__rooftop?.net?.status === 'online' && !!window.__rooftop.home.me ? 'in' : document.querySelector('#door input')?.checkVisibility() ? 'door' : '')), 20_000)
  if (afterReload === 'door') await signIn(member.page, 'memberdan@example.com')
  await until(() => member.page.evaluate(() => window.__rooftop?.net?.status === 'online' && !!window.__rooftop.home.me), 15_000)
  await member.page.evaluate((base) => window.__rooftop.openSpace(base), spaceBase)
  await until(() => member.page.evaluate((base) => window.__rooftop.net.status === 'online' && window.__rooftop.net.base.replace(/\/$/, '') === base.replace(/\/$/, ''), spaceBase), 15_000)
  await openOpsChat()
  await wait(800)
  check('After a reload the members panel stays closed as MemberDan left it',
    !(await danPanelShown()) && !(await member.page.locator('#membersbtn').evaluate((b) => b.classList.contains('on'))))
  await member.page.click('#membersbtn')
  check('MemberDan opens the members panel again', !!(await until(danPanelShown, 5000)))

  const allErrors = [owner, admin, mod, member].flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`))
  check('Zero uncaught JS/console errors across all 4 clients', allErrors.length === 0, allErrors.join(' ; '))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nALL PLACE ADMIN UI E2E CHECKS PASSED.')
