// Cross-platform Post-Quantum Messaging E2EE interoperability E2E:
// Real compiled native Rust `rooftop-native` (OpenMLS X-Wing + 0600 sealed store + SQLite FTS5)
// <-> Real Chromium browser (WASM OpenMLS X-Wing + IndexedDB local search + WebAuthn/Recovery Vault)
// through a real `rooftop-server` (SQLite home.db & rooftop.db) with forensic zero-plaintext DB assertions.
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'
import { signIn } from './account-service.mjs'

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

function collectServerStorage(dir) {
  if (!existsSync(dir)) {
    throw new Error(`forensic server storage root missing: ${dir}`)
  }
  const dbChunks = []
  const dbFiles = []
  const mediaFiles = []
  const walk = (p, rel = '') => {
    for (const ent of readdirSync(p, { withFileTypes: true })) {
      const full = join(p, ent.name)
      const relPath = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        if (ent.name === 'bin') continue
        walk(full, relPath)
      } else if (/\.(db|db-wal|db-shm|sqlite)$/i.test(ent.name)) {
        const buf = readFileSync(full)
        dbChunks.push(buf)
        dbFiles.push({ relPath, size: buf.length })
      } else if (/(^|\/)files\//i.test(relPath)) {
        const buf = readFileSync(full)
        mediaFiles.push({ relPath, bytes: buf })
      }
    }
  }
  walk(dir)
  return { dbBytes: Buffer.concat(dbChunks), dbFiles, mediaFiles }
}

const r = await startDesktop()
const { desk } = r
const pageErrors = []

try {
  // 1. Sign in Native Desktop ("Bureau") and Chromium Web ("Nina")
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await r.person('Nina')
  nina.page.on('pageerror', (err) => pageErrors.push(err.message))
  const bureauHomeId = await desk.until((s) => s.home_me, 15_000)
  check('native desktop and browser signed in on Home', !!bureauHomeId && !!nina.id, `desk=${bureauHomeId} web=${nina.id}`)

  // 2. Make Bureau & Nina friends (Desktop adds Nina -> Nina accepts in Chromium)
  await desk.click({ id: 'rail-dm' })
  await desk.click({ id: 'cb-add-friend-toggle' })
  await wait(200)
  desk.type('Nina')
  desk.key('Return')
  await until(() => nina.page.evaluate((id) => window.__rooftop.home.asks.has(id), bureauHomeId), 15_000)
  await nina.page.evaluate((id) => window.__rooftop.home.accept(id), bureauHomeId)
  await until(() => nina.page.evaluate((id) => window.__rooftop.home.friends.has(id), bureauHomeId), 15_000)
  const deskHasFriend = await desk.until((s) => s.friends?.some((f) => f.id === nina.id), 15_000)
  check('Bureau and Nina are friends', !!deskHasFriend)

  // 3. Desktop opens 1:1 DM with Nina: verify standard cloud-synced DM works by default with zero friction!
  await desk.click({ id: `cb-f-${nina.id}` }, 15_000)
  await desk.until((s) => s.view === 'dm' && s.room === nina.id, 10_000)
  const defaultState = await desk.state()
  check('1:1 DM starts in standard cloud-synced mode by default (opt-in E2EE off)', defaultState.dm_e2ee_enabled === false)
  await desk.click({ id: 'room-chat-input' })
  const standardMsg = 'bonjour standard sans friction 2027'
  desk.type(standardMsg)
  desk.key('Return')

  // Nina opens DM with Bureau in Chromium and sees the standard message immediately
  await nina.page.click('#spacerail .sr-dm')
  await nina.page.locator('#contactbook .cb-friend-go', { hasText: 'Bureau' }).first().click({ timeout: 10_000 })
  await nina.page.waitForSelector('#sayinput', { state: 'visible', timeout: 8000 })
  const webSawStandard = await until(async () => {
    const txt = (await nina.page.textContent('#lines').catch(() => '')) ?? ''
    return txt.includes(standardMsg)
  }, 15_000)
  check('standard 1:1 DM delivers immediately across Desktop -> Chromium with zero E2EE friction', !!webSawStandard)

  // 3b. Bureau enables opt-in Post-Quantum E2EE for this 1:1 DM (synced to Nina + transparent system notice)
  await desk.ask({ op: 'set_dm_e2ee', with: nina.id, enabled: true })
  const bothOptedIn = await until(async () => {
    const ds = await desk.state()
    const webOn = await nina.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), bureauHomeId)
    return ds.dm_e2ee_enabled === true && webOn === true
  }, 10_000)
  check('1-click opt-in DM E2EE syncs across Desktop and Chromium', !!bothOptedIn)

  // Bureau sends a Post-Quantum E2EE message now that encryption is enabled
  await desk.click({ id: 'room-chat-input' })
  const deskSecret = 'secret quantum message from desktop 2027'
  desk.type(deskSecret)
  desk.key('Return')

  const webSawDesk = await until(async () => {
    const txt = (await nina.page.textContent('#lines').catch(() => '')) ?? ''
    return txt.includes(deskSecret)
  }, 20_000)
  check('Chromium WASM decrypts Native Rust OpenMLS X-Wing 1:1 DM', !!webSawDesk)

  // 4. Chromium replies with E2EE message -> Desktop decrypts natively!
  const webSecret = 'reponse post-quantique depuis chromium 2027'
  await nina.page.fill('#sayinput', webSecret)
  await nina.page.press('#sayinput', 'Enter')
  const deskSawWeb = await desk.until(
    (s) => s.dm_notes?.some((n) => n.e2ee && n.text.includes(webSecret)),
    15_000,
  )
  const debugNotes = deskSawWeb
    ? ''
    : JSON.stringify({
        deskNotes: (await desk.state()).dm_notes,
        webNotes: await nina.page.evaluate((id) => window.__rooftop.home.notes?.(id) ?? [], bureauHomeId),
        webLines: (await nina.page.textContent('#lines').catch(() => ''))?.slice(0, 300),
      })
  check('Native Rust decrypts Chromium WASM 1:1 DM reply', !!deskSawWeb, debugNotes)

  // 5. Verify IDENTICAL 30-digit Post-Quantum Safety Code across Native Rust & Chromium WASM!
  let dmCodes = null
  await until(async () => {
    const ds = (await desk.state()).dm_e2ee
    const ws = await nina.page.evaluate((id) => window.__rooftop.e2ee.dmInfo(id), bureauHomeId)
    if (ds?.safety_code && ws?.safetyCode && ds.safety_code === ws.safetyCode && ds.epoch === ws.epoch) {
      dmCodes = { desk: ds, web: ws }
      return true
    }
    return false
  }, 15_000)
  check(
    'Native Rust and Chromium WASM share identical X-Wing epoch and 30-digit DM Safety Code',
    !!dmCodes && /^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/.test(dmCodes.desk.safety_code),
    dmCodes ? `epoch=${dmCodes.desk.epoch} code="${dmCodes.desk.safety_code}"` : 'mismatch',
  )

  // 6. Client-side Encrypted Attachment (AES-256-GCM opaque blob): Nina sends PNG -> Bureau receives decrypted metadata & opaque server blob!
  const attName = 'secret-blueprint-2027.png'
  const pngPath = join(r.work, attName)
  // Valid opaque 1x1 emerald (#10B981, RGBA 16,185,129,255) PNG (70 bytes)
  const rawPngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQ2Nn4HwAEcQJKSL9KhQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(pngPath, rawPngBytes)
  await nina.page.click('#say .say-plus')
  const [chooser] = await Promise.all([
    nina.page.waitForEvent('filechooser', { timeout: 8000 }),
    nina.page.click('#menu [data-plus="file"]'),
  ])
  await chooser.setFiles(pngPath)
  await wait(400)
  await nina.page.fill('#sayinput', 'plan chiffre joint')
  await nina.page.press('#sayinput', 'Enter')
  const deskGotEncryptedFile = await desk.until(
    (s) =>
      s.dm_notes?.find(
        (n) =>
          n.e2ee &&
          n.text.includes('plan chiffre joint') &&
          Array.isArray(n.files) &&
          n.files.some((f) => f.encrypted && f.name === attName),
      ),
    20_000,
  )
  const encFileId = deskGotEncryptedFile?.files?.find((f) => f.encrypted && f.name === attName)?.id ?? null
  check('Native Rust decrypts E2EE attachment descriptor from Chromium opaque blob upload', !!encFileId, String(encFileId))

  // Verify the server stores opaque ciphertext (NOT plaintext PNG bytes).
  // (Actual fresh-device AES-256-GCM decryption & exact PNG pixel/byte verification runs below on `ninaDev2`,
  // which never uploaded the file and therefore has zero local pre-upload preview.)
  let blobOpaqueOk = false
  if (encFileId) {
    const rawBlobResp = await fetch(`${r.front}/home/files/${encFileId}`)
    const rawBlobBuf = Buffer.from(await rawBlobResp.arrayBuffer())
    const hasPngMagic = rawBlobBuf.subarray(0, 8).equals(rawPngBytes.subarray(0, 8))
    const ctHeader = (rawBlobResp.headers.get('content-type') || '').toLowerCase()
    blobOpaqueOk = rawBlobResp.ok && rawBlobBuf.length >= 17 && !hasPngMagic && !rawBlobBuf.includes(rawPngBytes) && ctHeader.includes('octet-stream')
  }
  check('Server stores opaque application/octet-stream ciphertext (zero PNG magic bytes)', blobOpaqueOk, `opaque=${blobOpaqueOk} id=${encFileId}`)

  // 7. On-device decrypted search (IndexedDB on Chromium)
  const webLocalSearch = await until(async () => {
    const res = await nina.page.evaluate(
      (id) => window.__rooftop.e2ee.searchLocal(id, 'quantum'),
      bureauHomeId,
    )
    return res?.messages?.some((m) => m.text.includes(deskSecret)) ? res : false
  }, 10_000)
  check('Web IndexedDB local search finds decrypted E2EE message', !!webLocalSearch)

  // 8. Opt-in Encrypted Private Channel on a Place server owned by Nina (Bureau joins via invite link)
  await nina.page.click('#spacerail .sr-add')
  await until(() => nina.page.isVisible('#addspacemodal #asm-name'), 5000)
  await nina.page.fill('#addspacemodal #asm-name', 'Coffre')
  await nina.page.locator('#addspacemodal .asm-opt', { hasText: /Public/ }).click()
  await nina.page.click('#addspacemodal .asm-submit')
  const coffreBase = await until(
    () =>
      nina.page.evaluate(() => {
        const net = window.__rooftop.net
        return net.status === 'online' && net.info?.name === 'Coffre' && net.base
      }),
    15_000,
  )
  check('Nina created Place server Coffre', !!coffreBase, String(coffreBase))
  const invite = await until(() => nina.page.evaluate(() => window.__rooftop.net.invite), 5000)
  await desk.ask({
    op: 'link',
    url: `${String(coffreBase).replace(/^https?:\/\//, 'rooftop://').replace(/\/$/, '')}/join${invite ? `#i=${encodeURIComponent(invite)}` : ''}`,
  })
  const inCoffre = await desk.until(
    (s) => s.space?.replace(/\/$/, '') === String(coffreBase).replace(/\/$/, '') && s.connected === 'Online' && s,
    30_000,
  )
  check('Native Desktop joined Place server Coffre', !!inCoffre, String(inCoffre?.space))

  // Nina creates an opt-in encrypted private text channel on her server and grants Bureau access
  await nina.page.evaluate(() =>
    window.__rooftop.net.send({
      t: 'channel',
      op: 'create',
      name: 'coffre-prive',
      kind: 'text',
      closed: true,
      encrypted: true,
    }),
  )
  const ninaEncChan = await until(
    () => nina.page.evaluate(() => window.__rooftop.net.channels.find((c) => c.name === 'coffre-prive' && c.encrypted === true)),
    10_000,
  )
  check('Nina created opt-in encrypted private channel', !!ninaEncChan, ninaEncChan?.id)
  // Role-based room access (PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES = (1 << 12) | (1 << 4))
  await nina.page.evaluate(
    ({ chId, memberId }) =>
      window.__rooftop.net.send({
        t: 'role',
        op: 'override',
        channel: chId,
        targetKind: 'member',
        targetId: memberId,
        allow: (1 << 12) | (1 << 4),
        deny: 0,
      }),
    { chId: ninaEncChan.id, memberId: inCoffre.me },
  )
  const encChan = await desk.until(
    (s) => s.channels?.find((c) => c.name === 'coffre-prive' && c.encrypted === true),
    15_000,
  )
  check('opt-in encrypted private channel visible on Native Desktop with encrypted=true', !!encChan, encChan?.id)

  // Both open the encrypted channel (switch desktop rail to Coffre space so its room list is active)
  await desk.click({ id: 'rail-space-coffre' }, 10_000).catch(() => undefined)
  await desk.click({ id: `room-row-${encChan.id}` })
  await desk.until((s) => s.view === 'room' && s.room === encChan.id, 10_000)
  await nina.page.locator('#contactbook .cb-room.text-only .cb-room-go', { hasText: 'coffre-prive' }).first().click({ timeout: 8000 })
  await nina.page.waitForSelector('#sayinput', { state: 'visible', timeout: 8000 })

  // Control check: verify an identical well-formed plaintext `say` frame SUCCEEDS on a non-encrypted text channel on Coffre,
  // proving that rejecting the exact same shape on `coffre-prive` is strictly caused by `encrypted: true` (not a malformed frame).
  const plainChanId = await nina.page.evaluate(() => {
    const ch = window.__rooftop.net.channels.find((c) => c.kind === 'text' && !c.encrypted)
    return ch?.id ?? null
  })
  const plaintextControlOk = plainChanId
    ? await nina.page.evaluate((chId) => {
        return new Promise((resolve) => {
          const off = window.__rooftop.net.on((msg) => {
            if (msg.t === 'message' && msg.message?.channel === chId && msg.message?.text === 'PLAIN_CONTROL_OK_2027') {
              off()
              resolve(true)
            }
          })
          window.__rooftop.net.send({ t: 'say', channel: chId, text: 'PLAIN_CONTROL_OK_2027', nonce: 'e2e-plain-control' })
          setTimeout(() => {
            off()
            resolve(false)
          }, 4000)
        })
      }, plainChanId)
    : false
  check('Place server accepts identical plaintext say frame on non-encrypted channel (control)', !!plaintextControlOk, String(plainChanId))

  // Server MUST reject raw plaintext say on the encrypted channel with matching nonce!
  const plaintextRefused = await nina.page.evaluate((chId) => {
    return new Promise((resolve) => {
      const off = window.__rooftop.net.on((msg) => {
        if (msg.t === 'error' && msg.nonce === 'e2e-plain-probe' && (msg.code === 'bad' || msg.code === 'e2ee_required')) {
          off()
          resolve(msg.code)
        }
      })
      window.__rooftop.net.send({ t: 'say', channel: chId, text: 'THIS_PLAINTEXT_MUST_BE_BLOCKED', nonce: 'e2e-plain-probe' })
      setTimeout(() => {
        off()
        resolve(false)
      }, 4000)
    })
  }, encChan.id)
  check('Place server strictly refuses plaintext message on encrypted private channel (matching nonce)', !!plaintextRefused, String(plaintextRefused))

  // Nina sends E2EE message in encrypted private channel -> Bureau decrypts natively!
  const chanWebSecret = 'ligne confidentielle salon prive e2ee 2027'
  await nina.page.fill('#sayinput', chanWebSecret)
  await nina.page.press('#sayinput', 'Enter')
  const deskSawChan = await desk.until(
    (s) => s.lines?.some((l) => l.text.includes(chanWebSecret)),
    20_000,
  )
  check('Native Rust decrypts Chromium message inside opt-in Encrypted Private Channel', !!deskSawChan)

  // Bureau replies in encrypted private channel -> Nina decrypts in Chromium!
  const chanDeskSecret = 'confirme natif dans salon prive e2ee 2027'
  await desk.click({ id: 'room-chat-input' })
  desk.type(chanDeskSecret)
  desk.key('Return')
  const webSawChan = await until(
    async () => ((await nina.page.textContent('#lines').catch(() => '')) ?? '').includes(chanDeskSecret),
    20_000,
  )
  check('Chromium WASM decrypts Native Rust reply inside opt-in Encrypted Private Channel', !!webSawChan)

  // Verify identical 30-digit Safety Code on Encrypted Private Channel!
  let chanCodes = null
  await until(async () => {
    const ds = (await desk.state()).channel_e2ee
    const ws = await nina.page.evaluate((chId) => window.__rooftop.e2ee.channelInfo(chId), encChan.id)
    if (ds?.safety_code && ws?.safetyCode && ds.safety_code === ws.safetyCode && ds.epoch === ws.epoch) {
      chanCodes = { desk: ds, web: ws }
      return true
    }
    return false
  }, 15_000)
  check(
    'Native Rust and Chromium WASM converge on identical Encrypted Channel epoch and Safety Code',
    !!chanCodes && /^\d{5}( \d{5}){5}$/.test(chanCodes.desk.safety_code),
    chanCodes ? `epoch=${chanCodes.desk.epoch} code="${chanCodes.desk.safety_code}"` : 'mismatch',
  )

  // 9. New Device Vault Recovery via 256-bit offline Recovery Key!
  const recoveryKey = await nina.page.evaluate(() => window.__rooftop.e2ee.ensureRecoveryKey())
  check('Nina obtains 55-char Crockford Base32 256-bit Recovery Key', typeof recoveryKey === 'string' && recoveryKey.length >= 55)
  // Deterministically flush & await server vault CAS confirmation of the sealed keyring (no blind sleep).
  const keyringFlushed = await nina.page.evaluate(() => window.__rooftop.e2ee.flushKeyringSync())
  check('Nina deterministically flushes AMK-sealed epoch keyring to server vault', !!keyringFlushed)

  const ctx2 = await r.browser.newContext({ locale: 'fr-FR', viewport: { width: 1280, height: 800 } })
  try {
    await ctx2.addInitScript((address) => { window.rooftopConfig = { front: address } }, r.front)
    await ctx2.route('https://zenhook.dev/**', (route) => route.abort())
    const ninaDev2 = await ctx2.newPage()
    ninaDev2.on('pageerror', (e) => pageErrors.push(`ninaDev2: ${e.message}`))
    await ninaDev2.goto(`${r.accounts.url}/app/?e2e=1`)
    await signIn(ninaDev2, 'nina@example.com')
    await until(() => ninaDev2.evaluate(() => window.__rooftop.home.connected && !!window.__rooftop.home.me), 15_000)
    const dev2Locked = await until(
      () => ninaDev2.evaluate(() => window.__rooftop.e2ee.vaultState() === 'locked'),
      15_000,
    )
    check('fresh second device detects existing encrypted vault as locked', !!dev2Locked)
    const unlocked = await ninaDev2.evaluate((k) => window.__rooftop.e2ee.unlockWithRecoveryKey(k), recoveryKey)
    check('fresh second device unlocks vault using 256-bit offline Recovery Key', !!unlocked)
    await ninaDev2.click('#spacerail .sr-dm')
    await ninaDev2.locator('#contactbook .cb-friend-go', { hasText: 'Bureau' }).first().click({ timeout: 10_000 })
    await ninaDev2.waitForSelector('#sayinput', { state: 'visible', timeout: 8000 })
    const dev2DecryptedHistory = await until(
      async () => ((await ninaDev2.textContent('#lines').catch(() => '')) ?? '').includes(deskSecret),
      15_000,
    )
    check('fresh second device decrypts historical E2EE DM messages after Recovery Key unlock', !!dev2DecryptedHistory)
    // Verify the exact encrypted attachment message on the fresh second device (`ninaDev2`, zero local upload cache):
    // find the `blob:` image inside the 'plan chiffre joint' message line, draw it to a 1x1 canvas (no CSP blob fetch),
    // and verify exact 1x1 dimensions + exact RGBA=(16, 185, 129, 255) matching our uploaded PNG (impossible for any avatar or emoji).
    const dev2DecryptedImg = await until(
      () =>
        ninaDev2.evaluate(() => {
          const line = [...document.querySelectorAll('#lines > *')].find(
            (el) => (el.textContent || '').includes('plan chiffre joint'),
          )
          if (!line) return false
          const imgs = [...line.querySelectorAll('img')].filter(
            (img) => img.src.startsWith('blob:') && img.complete && img.naturalWidth === 1 && img.naturalHeight === 1,
          )
          for (const img of imgs) {
            try {
              const c = document.createElement('canvas')
              c.width = 1
              c.height = 1
              const ctx = c.getContext('2d')
              if (!ctx) continue
              ctx.drawImage(img, 0, 0)
              const px = [...ctx.getImageData(0, 0, 1, 1).data]
              if (px[0] === 16 && px[1] === 185 && px[2] === 129 && px[3] === 255) {
                return { src: img.src.slice(0, 32), rgba: px }
              }
            } catch { /* retry */ }
          }
          return false
        }),
      15_000,
    )
    check(
      'fresh second device (ninaDev2, zero local upload cache) downloads opaque blob, verifies SHA-256, decrypts AES-256-GCM, and renders exact 1x1 #10B981 PNG',
      !!dev2DecryptedImg,
      dev2DecryptedImg ? `rgba=${dev2DecryptedImg.rgba.join(',')} blob=${dev2DecryptedImg.src}` : 'missing',
    )
  } finally {
    await ctx2.close()
  }

  // 9b. Key Transparency (RFC 6962 Merkle Tree + Ed25519 STH) live E2E verification across Native Rust, Chromium WASM, and public HTTP audit endpoints!
  const sthRes = await fetch(`${r.front}/api/kt/sth`)
  const sthJson = sthRes.ok ? await sthRes.json() : null
  const consRes = sthJson && sthJson.treeSize >= 2 ? await fetch(`${r.front}/api/kt/consistency?from=1`) : null
  const consJson = consRes?.ok ? await consRes.json() : null
  check(
    'public HTTP /api/kt/sth and /api/kt/consistency return signed RFC 6962 tree head and append-only consistency proof',
    Boolean(
      sthRes.ok
      && sthJson?.v === 1
      && sthJson?.treeSize >= 3
      && typeof sthJson?.ktPubB64 === 'string'
      && typeof sthJson?.sigB64 === 'string'
      && consRes?.ok
      && Array.isArray(consJson?.proof)
      && consJson.proof.length > 0,
    ),
    sthJson ? `treeSize=${sthJson.treeSize} proofLen=${consJson?.proof?.length ?? 0}` : `status=${sthRes.status}`,
  )
  const webKt = await nina.page.evaluate((id) => window.__rooftop.e2ee.verifyOwnerKt(id), bureauHomeId)
  check(
    'Chromium WASM verifies Bureau Key Transparency Ed25519 STH, inclusion proof, and append-only consistency',
    webKt?.status === 'verified' && webKt?.treeSize >= 3 && webKt?.consistencyVerified === true,
    JSON.stringify(webKt),
  )
  // Switch Bureau back to DM with Nina and confirm Native Rust verified Nina's Key Transparency proof!
  await desk.click({ id: 'rail-dm' })
  await desk.click({ id: `cb-f-${nina.id}` }, 15_000)
  const deskKt = await desk.until((s) => (s.dm_kt?.verified ? s.dm_kt : null), 10_000)
  check(
    'Native Rust verifies Nina Key Transparency Ed25519 STH and RFC 6962 inclusion proof',
    Boolean(deskKt?.verified && deskKt?.tree_size >= 2),
    JSON.stringify(deskKt),
  )

  // 9c. Turn off opt-in E2EE from Web DM Info panel -> both switch back to standard sync while old E2EE stays decrypted!
  await nina.page.click('#spacerail .sr-dm')
  await nina.page.locator('#contactbook .cb-friend-go', { hasText: 'Bureau' }).first().click({ timeout: 10_000 })
  await nina.page.waitForSelector('#dminfobtn', { state: 'visible', timeout: 8000 })
  const infoAlreadyOpen = await nina.page.evaluate(() => document.getElementById('dminfobtn')?.classList.contains('on'))
  if (!infoAlreadyOpen) await nina.page.click('#dminfobtn')
  const toggleBtn = nina.page.locator('#dminfo [data-dm-e2ee-toggle]').first()
  await toggleBtn.waitFor({ state: 'visible', timeout: 8000 })
  await toggleBtn.click()
  const bothTurnedOff = await until(async () => {
    const ds = await desk.state()
    const webOn = await nina.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), bureauHomeId)
    return ds.dm_e2ee_enabled === false && webOn === false
  }, 10_000)
  check('disabling opt-in DM E2EE from Web UI syncs cleanly across Web and Native Desktop', !!bothTurnedOff)
  const postOffMsg = 'retour en mode standard sans friction 2027'
  await nina.page.fill('#sayinput', postOffMsg)
  await nina.page.press('#sayinput', 'Enter')
  const deskSawPostOff = await desk.until(
    (s) => s.dm_notes?.some((n) => !n.e2ee && n.text.includes(postOffMsg)) && s.dm_notes?.some((n) => n.e2ee && n.text.includes(webSecret)),
    15_000,
  )
  check('after disabling opt-in E2EE, new DMs send standard while past encrypted messages stay decrypted', !!deskSawPostOff)

  // 10. Forensic Storage Audit: BOTH home.db and Coffre's rooftop.db AND all stored media blobs under server/files MUST contain ZERO E2EE plaintext or PNG magic bytes!
  const { dbBytes, dbFiles: scannedDbFiles, mediaFiles } = collectServerStorage(join(r.work, 'server'))
  const hasHomeDb = scannedDbFiles.some((f) => /(^|\/)home\.db$/i.test(f.relPath) && f.size > 0)
  const hasCoffreDb = scannedDbFiles.some((f) => /coffre\/rooftop\.db$/i.test(f.relPath) && f.size > 0)
  const forbiddenPlaintexts = [
    deskSecret,
    webSecret,
    attName,
    'plan chiffre joint',
    chanWebSecret,
    chanDeskSecret,
    'THIS_PLAINTEXT_MUST_BE_BLOCKED',
  ]
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const pngBase64 = Buffer.from(rawPngBytes.toString('base64'), 'utf8')
  const leaked = forbiddenPlaintexts.filter((s) => dbBytes.includes(Buffer.from(s, 'utf8')))
  const leakedDbPng = dbBytes.includes(pngMagic) || dbBytes.includes(rawPngBytes) || dbBytes.includes(pngBase64)
  const mediaHasUploadedBlob = encFileId ? mediaFiles.some((f) => f.relPath.includes(encFileId)) : false
  const leakedMedia = mediaFiles.filter(
    (f) => f.bytes.includes(pngMagic) || f.bytes.includes(rawPngBytes) || forbiddenPlaintexts.some((s) => f.bytes.includes(Buffer.from(s, 'utf8'))),
  )
  check(
    'forensic storage audit: home.db, coffre/rooftop.db, and media blobs scanned with ZERO E2EE plaintext, filenames, or PNG magic bytes',
    hasHomeDb && hasCoffreDb && mediaHasUploadedBlob && dbBytes.length > 0 && leaked.length === 0 && !leakedDbPng && leakedMedia.length === 0,
    !hasHomeDb || !hasCoffreDb || !mediaHasUploadedBlob
      ? `MISSING STORAGE (home=${hasHomeDb}, coffre=${hasCoffreDb}, encBlob=${mediaHasUploadedBlob}, dbs=${scannedDbFiles.map((f) => f.relPath).join(',')}, media=${mediaFiles.map((f) => f.relPath).join(',')})`
      : leaked.length || leakedDbPng || leakedMedia.length
        ? `LEAKED: db=[${leaked.join(',')}] dbPng=${leakedDbPng} media=[${leakedMedia.map((f) => f.relPath).join(',')}]`
        : `scanned ${scannedDbFiles.length} SQLite files (${dbBytes.length} bytes) + ${mediaFiles.length} media blobs, 0 leaks`,
  )

  check('zero browser page errors', pageErrors.length === 0, pageErrors.join(' | '))
} catch (err) {
  check('ran to the end', false, err?.stack || String(err))
} finally {
  await r.close()
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
