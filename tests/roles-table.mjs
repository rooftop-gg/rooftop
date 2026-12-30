// End-to-end: the roles table (Paramètres du serveur › Rôles › Permissions), on a computer (1440 px) and a phone (390×844).
// - The owner unticks a right of Membre, sees it circled and counted, saves, and the server applies it.
// - On a phone: pills of roles, big boxes, « Membre · N droits sur 12 », the save bar above the bottom tabs, « Comparer ».
// - A moderator without « Gérer les rôles » sees every box locked, on both.
// Screenshots go to ROLES_SHOTS when set.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const SEND = 1 << 4
const INVITE = 1 << 2
const shots = process.env.ROLES_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!ok) failures.push(`${name}: ${detail}`)
}
const memberPerms = (who) => who.page.evaluate(() => window.__rooftop.net.roles.find((r) => r.id === 'member')?.perms)

const r = await startRooftop()
try {
  const owner = await r.person('OwnerAyk', { width: 1440, height: 900 })
  const mod = await r.person('ModCharly', { width: 1440, height: 900 })
  // The same accounts on a phone: a second tab of their session, 390×844.
  const onPhone = async (one) => {
    const page = await one.context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${r.accounts.url}/app/?e2e=1`)
    await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online' && !!window.__rooftop.home.me), 20_000)
    return { name: `${one.name} (phone)`, page, errors }
  }
  const ownerPhone = await onPhone(owner)
  const modPhone = await onPhone(mod)

  await owner.page.click('#spacerail .sr-add')
  await until(() => owner.page.isVisible('#addspacemodal #asm-name'), 5000)
  await owner.page.fill('#addspacemodal #asm-name', 'Guild HQ')
  await owner.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await owner.page.click('#addspacemodal .asm-submit')
  await until(() => owner.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'Guild HQ'), 15_000)
  const base = await owner.page.evaluate(() => window.__rooftop.net.base)
  for (const who of [mod, ownerPhone, modPhone]) {
    await who.page.evaluate((b) => window.__rooftop.openSpace(b), base)
    await until(() => who.page.evaluate((b) => {
      const net = window.__rooftop.net
      return net.status === 'online' && net.base.replace(/\/$/, '') === b.replace(/\/$/, '') && !!net.me
    }, base), 15_000)
  }
  const modId = await mod.page.evaluate(() => window.__rooftop.net.me)
  await owner.page.evaluate((id) => window.__rooftop.net.send({ t: 'role', op: 'assign', member: id, roleIds: ['mod'] }), modId)
  await until(() => mod.page.evaluate((id) => !!window.__rooftop.net.members.get(id)?.roleIds?.includes('mod'), modId), 8000)
  const start = await memberPerms(owner)
  check('Membre starts with Écrire and Inviter', (start & SEND) !== 0 && (start & INVITE) !== 0, String(start))

  // 1. Computer: default view is 1 role at a time with grouped switches + optional Compare matrix
  await owner.page.click('#contactbook .cb-srv-head')
  await until(() => owner.page.isVisible('.menu'), 4000)
  await owner.page.locator('.menu button', { hasText: /Paramètres du serveur|Server settings/i }).click()
  await owner.page.click('#ssm-tab-roles')
  await until(() => owner.page.isVisible('.rl-panel .rl-single'), 5000)

  const singleHead = await owner.page.evaluate(() => ({
    railRoles: [...document.querySelectorAll('.rl-list .rl-row')].map((el) => el.dataset.role),
    groups: [...document.querySelectorAll('.rl-single .rl-grp-title')].map((el) => el.textContent),
    switches: document.querySelectorAll('.rl-single .rl-switch').length,
    hasCompare: Boolean(document.querySelector('.rl-mcompare')),
  }))
  check('Desktop default: left rail shows roles by rank', JSON.stringify(singleHead.railRoles) === JSON.stringify(['owner', 'admin', 'mod', 'member']), JSON.stringify(singleHead.railRoles))
  check('Desktop default: 13 switches in 3 groups (Modération first)', singleHead.switches === 13 && singleHead.groups.join('|') === 'Modération|Texte|Général' && singleHead.hasCompare, JSON.stringify(singleHead))

  // Select Membre in the left rail and toggle Écrire via single-role switch
  await owner.page.locator('.rl-list .rl-row[data-role="member"]').click()
  await until(() => owner.page.isVisible(`.rl-single .rl-switch[data-role="member"][data-bit="${SEND}"]`), 3000)
  await owner.page.locator(`.rl-single .rl-switch[data-role="member"][data-bit="${SEND}"]`).click()
  await until(() => owner.page.isVisible('.rl-savebar'), 3000)
  const pending = await owner.page.evaluate((bit) => {
    const sw = document.querySelector(`.rl-single .rl-switch[data-role="member"][data-bit="${bit}"]`)
    const row = sw?.closest('.rl-prow')
    return {
      bar: document.querySelector('.rl-savebar')?.textContent ?? '',
      changed: Boolean(row?.classList.contains('changed')),
      modPill: Boolean(row?.querySelector('.rl-mod-pill')),
      checked: sw?.checked,
    }
  }, SEND)
  check('Untoggled switch is highlighted with Modified pill and counted, nothing sent yet', pending.changed && pending.modPill && pending.checked === false && /1 modification non enregistrée/.test(pending.bar), JSON.stringify(pending))
  check('Server still holds the old rights before saving', (await memberPerms(mod)) === start)
  if (shots) await owner.page.locator('.rl-panel').screenshot({ path: join(shots, 'roles-single-desktop.png') })
  await owner.page.locator('.rl-savebar .rl-save').click()
  const applied = await until(async () => ((await memberPerms(mod)) & SEND) === 0, 8000)
  check('Enregistrer: the server takes Écrire from Membre', !!applied, String(await memberPerms(mod)))
  await until(async () => !(await owner.page.isVisible('.rl-savebar')), 4000)
  check('Save bar gone once the server holds it', !(await owner.page.isVisible('.rl-savebar')))

  // Toggle Compare matrix view on desktop
  await owner.page.locator('.rl-mcompare').click()
  await until(() => owner.page.isVisible('.rl-panel .rl-mtable'), 5000)
  const head = await owner.page.evaluate(() => ({
    cols: [...document.querySelectorAll('.rl-mtable thead th.rl-mcol')].map((th) => th.dataset.role),
    rows: document.querySelectorAll('.rl-mtable tbody tr:not(.rl-mgrp)').length,
    groups: [...document.querySelectorAll('.rl-mgrp td')].map((td) => td.textContent),
    rank: document.querySelector('.rl-rank')?.textContent ?? '',
    ownerLocked: [...document.querySelectorAll('.rl-cell[data-role="owner"]')].every((b) => b.disabled && b.classList.contains('on')),
    othersOpen: [...document.querySelectorAll('.rl-cell:not([data-role="owner"])')].every((b) => !b.disabled),
    modCount: document.querySelector('th.rl-mcol[data-role="mod"]')?.textContent ?? '',
  }))
  check('Compare view: columns are the roles by rank', JSON.stringify(head.cols) === JSON.stringify(['owner', 'admin', 'mod', 'member']), JSON.stringify(head.cols))
  check('Compare view: 13 rights in 3 groups', head.rows === 13 && head.groups.join('|') === 'Modération|Texte|Général', `${head.rows} ${head.groups.join('|')}`)
  check('Compare view: rank line above the table', /Rang :\s*Propriétaire›Admin›Modérateur›Membre/.test(head.rank.replace(/\s*›\s*/g, '›')), head.rank)
  check('Compare view: Owner column locked and full; the others open to the owner', head.ownerLocked && head.othersOpen)
  check('Compare view: Mod column shows its badge and member count', /MOD/.test(head.modCount) && /1 membre/.test(head.modCount), head.modCount)

  // 2. Computer: a moderator without « Gérer les rôles » has no such tab; with it, only the roles under theirs open
  await mod.page.evaluate(() => window.__rooftop.rolesModal.open())
  await until(() => mod.page.isVisible('#ssm-tab-members'), 5000)
  check('Mod (computer): no « Rôles » tab without the right', !(await mod.page.isVisible('#ssm-tab-roles')) && !(await mod.page.isVisible('.rl-panel')))
  await owner.page.evaluate(() => {
    const role = window.__rooftop.net.roles.find((r) => r.id === 'mod')
    window.__rooftop.net.send({ t: 'role', op: 'update', id: 'mod', perms: role.perms | 2 })
  })
  await until(() => mod.page.isVisible('#ssm-tab-roles'), 5000)
  await mod.page.click('#ssm-tab-roles')
  await until(() => mod.page.isVisible('.rl-panel .rl-single'), 5000)
  await mod.page.locator('.rl-mcompare').click()
  await until(() => mod.page.isVisible('.rl-panel .rl-mtable'), 5000)
  const modView = await mod.page.evaluate(() => {
    const cells = [...document.querySelectorAll('.rl-cell:not([data-role="member"])')]
    return { n: cells.length, locked: cells.filter((b) => b.disabled && b.classList.contains('lock')).length }
  })
  check('Mod (computer): their own role and those above are locked', modView.n === 39 && modView.locked === 39, JSON.stringify(modView))
  await mod.page.locator('.rl-cell[data-role="admin"]').first().click({ force: true }).catch(() => {})
  check('Mod (computer): a click on a lock changes nothing', !(await mod.page.isVisible('.rl-savebar')))

  // 3. Phone: 2-screen native flow (Role list -> tap Membre -> Single-role detail)
  await ownerPhone.page.evaluate(() => window.__rooftop.rolesModal.open())
  await until(() => ownerPhone.page.isVisible('.rl-panel.is-mob-list .rl-list'), 5000)
  await ownerPhone.page.locator('.rl-list .rl-row[data-role="member"]').click()
  await until(() => ownerPhone.page.isVisible('.rl-panel.is-mob-detail .rl-single'), 5000)
  const phone = await ownerPhone.page.evaluate(() => ({
    asideHidden: getComputedStyle(document.querySelector('.rl-aside')).display === 'none',
    backVisible: getComputedStyle(document.querySelector('.rl-back')).display !== 'none',
    tabText: document.querySelector('.rl-tab.on')?.textContent ?? '',
    swWidth: document.querySelector('.rl-single .rl-switch')?.getBoundingClientRect().width ?? 0,
    width: document.documentElement.scrollWidth,
  }))
  check('Phone: tapping Membre opens full-width detail with back button and zero overflow', phone.asideHidden && phone.backVisible && phone.swWidth >= 34 && phone.width <= 390, JSON.stringify(phone))
  check('Phone: Permissions tab shows live count (4 / 13) after saving Écrire off', /4\s*\/\s*13/.test(phone.tabText), phone.tabText)
  await ownerPhone.page.locator(`.rl-single .rl-switch[data-role="member"][data-bit="${INVITE}"]`).click()
  await until(() => ownerPhone.page.isVisible('.rl-savebar'), 3000)
  const bar = await ownerPhone.page.evaluate(() => {
    const b = document.querySelector('.rl-savebar').getBoundingClientRect()
    const tabs = document.querySelector('#mobiletabs')
    const t = tabs && !tabs.hidden ? tabs.getBoundingClientRect() : null
    return { bottom: Math.round(b.bottom), tabsTop: t ? Math.round(t.top) : null, text: document.querySelector('.rl-savebar').textContent, h: innerHeight }
  })
  check('Phone: save bar sits right above the bottom tabs', bar.tabsTop !== null ? bar.bottom <= bar.tabsTop && bar.bottom >= bar.tabsTop - 4 : bar.bottom <= bar.h && bar.bottom >= bar.h - 4, JSON.stringify(bar))
  if (shots) await ownerPhone.page.screenshot({ path: join(shots, 'roles-table-phone.png') })
  const lastRow = await ownerPhone.page.evaluate(() => {
    const box = document.querySelector('.rl-panel .rl-content')
    box.scrollTop = box.scrollHeight
    const rows = [...document.querySelectorAll('.rl-prow')]
    const last = rows[rows.length - 1].getBoundingClientRect()
    const bar = document.querySelector('.rl-savebar').getBoundingClientRect()
    box.scrollTop = 0
    return { lastBottom: Math.round(last.bottom), barTop: Math.round(bar.top) }
  })
  check('Phone: scrolled to the end, the last right stays above the save bar', lastRow.lastBottom <= lastRow.barTop, JSON.stringify(lastRow))
  await ownerPhone.page.locator('.rl-savebar .rl-save').click()
  const phoneApplied = await until(async () => ((await memberPerms(owner)) & INVITE) === 0, 8000)
  check('Phone: Enregistrer, the server takes Inviter from Membre', !!phoneApplied)

  await ownerPhone.page.locator('.rl-mcompare').click()
  await until(() => ownerPhone.page.isVisible('.rl-mgrid'), 3000)
  const cmp = await ownerPhone.page.evaluate(() => {
    const g = document.querySelector('.rl-mgrid')
    g.scrollLeft = 400
    const first = document.querySelector('.rl-mperm')
    return { single: Boolean(document.querySelector('.rl-single')), sticky: getComputedStyle(first).position, scrolls: g.scrollWidth > g.clientWidth, left: Math.round(first.getBoundingClientRect().left - g.getBoundingClientRect().left) }
  })
  check('Phone « Comparer »: the whole grid scrolls sideways, first column fixed', !cmp.single && cmp.sticky === 'sticky' && cmp.scrolls && cmp.left <= 2, JSON.stringify(cmp))
  if (shots) await ownerPhone.page.screenshot({ path: join(shots, 'roles-table-phone-compare.png') })

  // 4. Phone: the moderator again, locked on Admin
  await modPhone.page.evaluate(() => window.__rooftop.rolesModal.open('admin'))
  await until(() => modPhone.page.isVisible('.rl-panel.is-mob-detail .rl-single'), 5000)
  const modPh = await modPhone.page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.rl-single .rl-switch')]
    return { n: boxes.length, locked: boxes.filter((b) => b.disabled).length, note: document.querySelector('.rl-single .rl-lock-note')?.textContent ?? '' }
  })
  check('Mod (phone): every switch locked, with the reason', modPh.n === 13 && modPh.locked === 13 && modPh.note !== '', JSON.stringify(modPh))

  // 5. Computer with 8 roles: scrolling both down and right keeps thead pinned at top, left permission column pinned at left, and cells aligned with role headers.
  for (const extra of ['Guilde', 'VIP', 'Live', 'Bot']) {
    await owner.page.evaluate((name) => window.__rooftop.net.send({ t: 'role', op: 'create', name, color: '#1EFF00' }), extra)
    await until(() => owner.page.evaluate((name) => [...document.querySelectorAll('.rl-mtable thead th.rl-mcol')].some((th) => th.textContent?.includes(name)), extra), 6000)
  }
  const eightRolesScroll = await owner.page.evaluate(() => {
    const grid = document.querySelector('.rl-mgrid')
    const head = document.querySelector('.rl-mtable thead th.rl-mcol')
    if (!grid || !head) return { ok: false, reason: 'missing grid/head' }
    const labelInsets = () => {
      const left = grid.getBoundingClientRect().left + grid.clientLeft
      return [...grid.querySelectorAll('.rl-mgrp td > span, .rl-mperm b, .rl-mperm small')]
        .map((label) => Math.round(label.getBoundingClientRect().left - left))
    }
    const before = labelInsets()
    grid.scrollTop = 260
    grid.scrollLeft = 240
    const after = labelInsets()
    const gRect = grid.getBoundingClientRect()
    const hRect = head.getBoundingClientRect()
    const permCell = document.querySelector('.rl-mtable tbody tr:not(.rl-mgrp) .rl-mperm')
    const pRect = permCell?.getBoundingClientRect()
    const headers = [...document.querySelectorAll('.rl-mtable thead th.rl-mcol')]
    const firstRowCells = [...document.querySelectorAll('.rl-mtable tbody tr:not(.rl-mgrp)')[0]?.querySelectorAll('td.rl-mcell') ?? []]
    let maxDrift = 0
    for (let i = 0; i < headers.length && i < firstRowCells.length; i++) {
      const hc = headers[i].getBoundingClientRect()
      const cc = firstRowCells[i].getBoundingClientRect()
      const drift = Math.abs((hc.left + hc.width / 2) - (cc.left + cc.width / 2))
      if (drift > maxDrift) maxDrift = drift
    }
    return {
      ok: true,
      roleCount: headers.length,
      insets: [...new Set([...before, ...after])],
      topInset: Math.round(head.querySelector('.rl-mh-name').getBoundingClientRect().top - hRect.top),
      scrolledY: grid.scrollTop,
      scrolledX: grid.scrollLeft,
      headPinnedTop: Math.abs(hRect.top - gRect.top) <= 3,
      permPinnedLeft: pRect ? Math.abs(pRect.left - gRect.left) <= 3 : false,
      maxDriftPx: Math.round(maxDrift * 10) / 10,
    }
  })
  if (shots) await owner.page.locator('.rl-panel').screenshot({ path: join(shots, 'roles-table-8roles-scrolled.png') })
  check('permission names, descriptions and groups keep their inset on both axes', eightRolesScroll.scrolledX > 0 && eightRolesScroll.insets.length === 1 && eightRolesScroll.insets[0] === 16 && eightRolesScroll.topInset >= 8, JSON.stringify(eightRolesScroll))
  check('8 roles: vertical + horizontal scroll keeps header pinned top, permissions pinned left, and columns aligned', eightRolesScroll.ok && eightRolesScroll.roleCount >= 8 && eightRolesScroll.scrolledY > 0 && eightRolesScroll.headPinnedTop && eightRolesScroll.permPinnedLeft && eightRolesScroll.maxDriftPx <= 2, JSON.stringify(eightRolesScroll))

  await wait(200)
  const allErrors = [owner, mod, ownerPhone, modPhone].flatMap((p) => p.errors.map((e) => `${p.name}: ${e}`))
  check('Zero uncaught JS/console errors', allErrors.length === 0, allErrors.join(' ; '))
} finally {
  await r.close()
}

if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('\nALL ROLES TABLE E2E CHECKS PASSED.')
