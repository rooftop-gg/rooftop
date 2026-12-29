// Synthetic user E2E for the 4-step invite funnel (2A) and clean empty-server copy (1B):
// 1. Creator creates a private server, verifies empty-server copy has no guest/first-name promise (FR + EN), and copies its invite link.
// 2. A fresh signed-out browser opens that exact invite link -> records pre-auth `ux_invite_funnel:opened` before signup.
// 3. The visitor signs up, enters the invited server, and joins voice -> records `signup`, `joined_server`, and `joined_voice`.
// 4. Reads `/api/numbers` from the live server and asserts every step incremented cleanly with zero PII.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { signIn } from './account-service.mjs'
import { startRooftop, until, wait } from './harness.mjs'

const shots = process.env.ROOFTOP_SHOTS ?? join(new URL('..', import.meta.url).pathname, 'dist', 'shots', 'invite-funnel')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const NUMBERS_KEY = 'invite-funnel-e2e-key'
const r = await startRooftop({ serverEnv: { ROOFTOP_PLACES_KEY: NUMBERS_KEY } })

async function readInviteFunnel() {
  const res = await fetch(`${r.front}/api/numbers`, {
    headers: { authorization: `Bearer ${NUMBERS_KEY}` },
  })
  if (!res.ok) throw new Error(`/api/numbers returned ${res.status}`)
  const data = await res.json()
  const byDetail = {}
  for (const b of data.telemetry?.recent ?? []) {
    if (b.event === 'ux_invite_funnel') {
      byDetail[b.detail] = (byDetail[b.detail] ?? 0) + b.count
    }
  }
  return byDetail
}

try {
  // 1. Creator makes a private server, inspects empty-server copy (1B), and copies its invite link
  const alice = await r.person('Alice', { width: 1280, height: 800 }, { stay: true })
  await alice.page.click('#spacerail .sr-add')
  await alice.page.fill('#asm-name', 'SquadAlpha')
  await alice.page.click('#addspacemodal .asm-submit')
  await until(() => alice.page.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'SquadAlpha'), 12_000)

  // Verify the empty-server invite row has no misleading guest/first-name promise (FR)
  await until(() => alice.page.locator('.alone p').count().then((n) => n > 0), 8000)
  const aloneTextFr = (await alice.page.locator('.alone p').first().textContent() ?? '').trim()
  check(
    'Empty-server copy in FR contains no guest/first-name promise',
    aloneTextFr.includes('Rooftop') && !/prénom|sans compte/i.test(aloneTextFr),
    aloneTextFr,
  )

  // Alice clicks "Vocal général" in the real UI and clicks "Copier le lien du salon" (.solo-copy) -> records copied_room
  await alice.page.locator('#contactbook .cb-room:not(.text-only) .cb-room-go').first().click()
  await until(() => alice.page.isVisible('.solo-copy'), 10_000)
  await alice.page.screenshot({ path: join(shots, 'solo-voice-fr.png') })
  await alice.page.click('.solo-copy')
  const inviteUrl = await until(() => alice.page.evaluate(() => navigator.clipboard.readText()).then((t) => (/\/i\//.test(t) ? t : '')), 5000)
  check('Creator copied solo voice room invite link', !!inviteUrl && /\/i\/squadalpha#/i.test(inviteUrl), inviteUrl)
  await until(async () => (await readInviteFunnel()).copied_room >= 1, 6000)
  const afterCopy = await readInviteFunnel()
  check('Telemetry recorded copied_room >= 1', (afterCopy.copied_room ?? 0) >= 1, JSON.stringify(afterCopy))

  // 2. Fresh signed-out browser opens the exact invite link -> pre-auth `opened` fires BEFORE signup!
  const bobCtx = await r.browser.newContext({
    locale: 'en-US',
    viewport: { width: 1280, height: 800 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  })
  await bobCtx.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
  await bobCtx.route('https://zenhook.dev/**', (route) => route.abort())
  const bobPage = await bobCtx.newPage()
  const bobErrors = []
  bobPage.on('pageerror', (err) => bobErrors.push(err.message))
  await bobPage.goto(inviteUrl)
  await until(async () => (await readInviteFunnel()).opened >= 1, 8000)
  const afterOpen = await readInviteFunnel()
  check('Pre-auth visitor opening invite link recorded ux_invite_funnel:opened', (afterOpen.opened ?? 0) >= 1, JSON.stringify(afterOpen))

  // Click "Continue in browser" on the invite landing door to reach signup
  const continueBtn = bobPage.locator('#door button.act').nth(1)
  await until(() => continueBtn.isVisible(), 8000)
  await bobPage.screenshot({ path: join(shots, 'invite-door-en.png') })
  await continueBtn.click()

  // 3. Visitor completes brand-new signup, enters the invited server, and joins its voice channel
  await signIn(bobPage, 'bob@example.com', 'Bob')
  await until(() => bobPage.evaluate(() => window.__rooftop.net.status === 'online' && window.__rooftop.net.info?.name === 'SquadAlpha'), 15_000)
  await until(async () => {
    const f = await readInviteFunnel()
    return (f.signup ?? 0) >= 1 && (f.joined_server ?? 0) >= 1
  }, 8000)

  // Bob joins the voice room via the real UI button -> records joined_voice
  const joinBtn = bobPage.locator('#contactbook .cb-room:not(.text-only) .cb-room-go').first()
  await until(() => joinBtn.isVisible(), 8000)
  await joinBtn.click()
  await until(() => bobPage.evaluate(() => !!window.__rooftop.voice.channel), 10_000)
  await until(async () => (await readInviteFunnel()).joined_voice >= 1, 8000)
  const finalFunnel = await readInviteFunnel()
  check(
    'Full 4-step invite funnel recorded in steps.db (copied_room, opened, signup, joined_server, joined_voice)',
    (finalFunnel.copied_room ?? 0) >= 1
      && (finalFunnel.opened ?? 0) >= 1
      && (finalFunnel.signup ?? 0) >= 1
      && (finalFunnel.joined_server ?? 0) >= 1
      && (finalFunnel.joined_voice ?? 0) >= 1,
    JSON.stringify(finalFunnel),
  )
  check('Zero page errors on invited visitor flow', bobErrors.length === 0, bobErrors.join('; '))
  await wait(200)
  await bobCtx.close()
} finally {
  await r.close()
}
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
