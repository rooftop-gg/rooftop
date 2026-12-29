// Cross-platform Post-Quantum Voice E2EE interoperability E2E:
// Real native Rust `rooftop-native` (OpenMLS X-Wing + `livekit 0.12.2` HKDF SFrame)
// <-> Real Chromium browser (WASM OpenMLS X-Wing + `livekit-client 2.26.3` WebCrypto HKDF SFrame)
// through a real `rooftop-server` + real `livekit-server` SFU.
import { createSocket } from 'node:dgram'
import { startDesktop } from './desktop.mjs'
import { until } from './harness.mjs'

const freeUdpPort = () =>
  new Promise((resolve, reject) => {
    const sock = createSocket('udp4')
    sock.once('error', reject)
    sock.bind(0, '0.0.0.0', () => {
      const { port } = sock.address()
      sock.close(() => resolve(port))
    })
  })

const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

const mediaUdp = await freeUdpPort()
const r = await startDesktop({
  desktopArgs: ['--test-tone'],
  serverEnv: { ROOFTOP_MEDIA_IP: '127.0.0.1', ROOFTOP_MEDIA_UDP: String(mediaUdp) },
})
const { desk } = r
const pageErrors = []
const webSframeErrors = []
let trackSframeErrors = false
try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await r.person('Nina')
  nina.page.on('pageerror', (err) => pageErrors.push(err.message))
  nina.page.on('console', (msg) => {
    const text = msg.text()
    if (trackSframeErrors && text.includes('[voice-e2ee] sframe notice')) {
      webSframeErrors.push(text)
    }
  })
  check('native desktop and browser signed in', !!(await desk.state()).me && !!nina.id, `web=${nina.id}`)

  // Create a fresh voice channel on the hub and join from BOTH native desktop and browser.
  await desk.click({ id: 'rail-space-hub' })
  const hubBtn = nina.page.locator('#spacerail [data-space-slug="hub"]')
  if (await hubBtn.count()) await hubBtn.first().click()
  else await nina.page.locator('#spacerail [data-space-slug]').first().click()
  const ninaPlaceId = await until(() => nina.page.evaluate(() => window.__rooftop.net.me), 10_000)
  check('browser connected to hub place', !!ninaPlaceId, ninaPlaceId)
  await nina.page.evaluate(() =>
    window.__rooftop.net.send({ t: 'channel', op: 'create', name: 'E2EE Lab', kind: 'voice', ephemeral: false }),
  )
  const lab = await desk.until((s) => s.channels.find((c) => c.name === 'E2EE Lab' && c.kind === 'voice'))
  // Read desktop's Hub place member ID AFTER switching to Hub (matching `ninaPlaceId` above).
  const deskMe = (await desk.state()).me
  check('voice channel visible on desktop', !!lab && !!deskMe, `${lab?.id} desk=${deskMe}`)

  // 1. Desktop joins voice first (bootstraps epoch 0 in native Rust OpenMLS X-Wing).
  await desk.click({ id: `room-row-${lab.id}` })
  const deskSolo = await desk.until(
    (s) => s.voice === lab.id && s.voice_e2ee?.status === 'active' && s.voice_e2ee?.privacyCode?.length > 10,
    15_000,
  )
  check(
    'desktop bootstraps native OpenMLS X-Wing epoch 0',
    !!deskSolo,
    JSON.stringify(deskSolo?.voice_e2ee),
  )

  // 2. Chromium browser joins the SAME voice room (WASM OpenMLS X-Wing + LiveKit SFrame worker).
  await nina.page.evaluate((ch) => window.__rooftop.voice.join(ch), lab.id)

  // 3. BOTH native Rust desktop AND Chromium WASM MUST converge to the EXACT same epoch,
  //    suite (`mls-xwing-sframe-v1`), 2-member verified leaf roster, and 30-digit Voice Privacy Code!
  let pairMatch = null
  await until(async () => {
    const ds = (await desk.state()).voice_e2ee
    const ws = await nina.page.evaluate(() => ({
      e2ee: window.__rooftop.voice.e2ee,
      mediaLive: window.__rooftop.voice.mediaLive,
    }))
    if (
      ds?.status === 'active' &&
      ws.e2ee?.status === 'active' &&
      ws.mediaLive &&
      ds.verifiedMembers?.length === 2 &&
      ws.e2ee.verifiedMembers?.length === 2 &&
      ds.epoch === ws.e2ee.epoch &&
      ds.privacyCode &&
      ds.privacyCode === ws.e2ee.privacyCode
    ) {
      pairMatch = { desk: ds, web: ws.e2ee }
      return true
    }
    return false
  }, 20_000)

  check(
    'native Rust desktop and Chromium WASM converge on identical X-Wing epoch & 30-digit Voice Privacy Code',
    !!pairMatch,
    pairMatch
      ? `epoch=${pairMatch.desk.epoch} suite=${pairMatch.desk.suite} code="${pairMatch.desk.privacyCode}" members=${JSON.stringify(pairMatch.desk.verifiedMembers)}`
      : JSON.stringify({
          desk: (await desk.state()).voice_e2ee,
          web: await nina.page.evaluate(() => window.__rooftop.voice.e2ee),
        }),
  )
  check(
    'privacy code matches 6x5 format',
    /^\d{5} \d{5} \d{5} \d{5} \d{5} \d{5}$/.test(pairMatch?.desk.privacyCode ?? ''),
    pairMatch?.desk.privacyCode,
  )
  check(
    'zero ghost peers and zero legacy peers on both sides',
    (pairMatch?.desk.unverifiedPeers?.length ?? 1) === 0 &&
      (pairMatch?.web.unverifiedPeers?.length ?? 1) === 0 &&
      (pairMatch?.desk.legacyPeers?.length ?? 1) === 0 &&
      (pairMatch?.web.legacyPeers?.length ?? 1) === 0,
  )

  // 4. Bidirectional SFrame audio encryption/decryption proof across Rust `livekit 0.12.2` <-> Chromium `livekit-client 2.26.3`:
  //    - Desktop sends `--test-tone` encrypted with its X-Wing MLS sender key -> Chromium SFrame worker decrypts -> WebAudio detects audible PCM (`voice.speaking(deskMe)`).
  //    - Nina opens her Chromium fake-mic gate -> Chromium SFrame worker encrypts -> Rust `FrameCryptor` decrypts -> `E2eeStateChanged` emits `state=Ok` with zero post-convergence `DecryptionFailed`.
  trackSframeErrors = true
  const e2eeLogAfterConverge = desk.e2eeLog().length
  await nina.page.evaluate(() => window.__rooftop.voice.setSettings({ noise: 'off', autoSensitivity: false, gate: -100 }))
  const webHeardDesk = await until(async () => {
    const res = await nina.page.evaluate(async (id) => {
      const st = await window.__rooftop.voice.stats()
      return {
        speaking: window.__rooftop.voice.speaking(id),
        audio: st?.[id]?.audio ?? 0,
        e2eeStatus: window.__rooftop.voice.e2ee.status,
      }
    }, deskMe)
    return res.speaking && res.audio > 0 && res.e2eeStatus === 'active' ? res : false
  }, 15_000)
  check(
    'browser decrypts and hears native Rust SFrame-encrypted test tone',
    !!webHeardDesk,
    JSON.stringify(webHeardDesk),
  )

  const deskDecryptedWeb = await until(async () => {
    const out = desk.e2eeLog()
    const cryptorOk = out.includes(`voice e2ee frame_cryptor peer=${ninaPlaceId} state=Ok`)
    const decodedAudio = out.includes(`remote audio first frame peer=${ninaPlaceId}`)
    return cryptorOk && decodedAudio
  }, 15_000)
  const deskDecryptFailed = desk.e2eeLog().slice(e2eeLogAfterConverge).includes('DecryptionFailed')
  check(
    'native Rust FrameCryptor decrypts and decodes browser SFrame-encrypted audio with zero DecryptionFailed',
    !!deskDecryptedWeb && !deskDecryptFailed,
    deskDecryptFailed ? 'DecryptionFailed seen after convergence in desktop E2EE log' : `ok=${!!deskDecryptedWeb} peer=${ninaPlaceId}`,
  )
  check(
    'zero browser SFrame decryption errors after epoch convergence',
    webSframeErrors.length === 0,
    webSframeErrors.join(' | '),
  )

  // 5. Web Connection Info popover displays the E2EE badge and exact 30-digit Voice Privacy Code.
  await nina.page.waitForSelector('.udock-conn-btn .udock-e2ee-ic.ok', { timeout: 5000 })
  await nina.page.click('.udock-conn-btn')
  const ciText = await nina.page.locator('.conninfo-pop .ci-e2ee').textContent({ timeout: 5000 })
  check(
    'web Connection Info displays E2EE Post-quantique and exact privacy code',
    !!pairMatch &&
      !!ciText &&
      ciText.includes('E2EE') &&
      ciText.includes('X-Wing') &&
      pairMatch.desk.privacyCode.split(' ').every((grp) => ciText.includes(grp)),
    ciText?.trim(),
  )

  // 6. Desktop Connection Info popover displays the exact same Voice Privacy Code in GPUI.
  await desk.click({ id: 'udock-conn-info' })
  const deskCodeNode = await desk.find({ id: 'ci-e2ee-code' }, 5000)
  check(
    'native desktop Connection Info renders the exact same Voice Privacy Code',
    !!pairMatch && !!deskCodeNode && deskCodeNode.label === pairMatch.desk.privacyCode,
    deskCodeNode?.label,
  )

  // 7. Browser leaves voice -> Desktop rotates epoch & removes Nina's leaf cleanly (PCS).
  const epochBeforeLeave = pairMatch?.desk.epoch ?? 0
  const codeBeforeLeave = pairMatch?.desk.privacyCode ?? ''
  await nina.page.evaluate(() => window.__rooftop.voice.leave())
  const deskAfterLeave = await desk.until(
    (s) =>
      s.voice_e2ee?.status === 'active' &&
      s.voice_e2ee?.epoch > epochBeforeLeave &&
      s.voice_e2ee?.verifiedMembers?.length === 1 &&
      s.voice_e2ee?.privacyCode !== codeBeforeLeave,
    15_000,
  )
  check(
    'desktop rotates MLS epoch and privacy code immediately after browser leaves (PCS)',
    !!deskAfterLeave,
    JSON.stringify(deskAfterLeave?.voice_e2ee),
  )
  check('zero browser page errors', pageErrors.length === 0, pageErrors.join(' | '))
} catch (err) {
  check('ran to the end', false, err?.stack || String(err))
} finally {
  await r.close()
}

console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
