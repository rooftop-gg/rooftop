// Someone updates Rooftop on an iPhone, from the web shell of before 2792 to the native app: still signed in, and their
// encrypted messages still readable. The iPhone's side of tests/phone-upgrade.mjs, in a simulator of its own.
//
//   ROOFTOP_MAC=<ssh name> ROOFTOP_OLD_APP=<shell> ROOFTOP_NEW_APP=<native> node tests/iphone-upgrade.mjs
//
// The apps are .tgz of an App.app built for the simulator and signed by Xcode (unsigned, it has no keychain), allowed to
// speak http to names under localhost. The shell is built for the addresses below, without its content policy, and with
// this in its page's head: a loop that asks 127.0.0.1:47370/next for code, runs it, and posts what it gave.
// With ROOFTOP_BETWEEN_APP, a native app from before the takeover comes in between: Mia signs in by hand, her vault stays
// locked, and the next update opens it.
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { CODE } from './account-service.mjs'
import { startRooftop, turn, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const { ROOFTOP_MAC: mac, ROOFTOP_OLD_APP: before, ROOFTOP_NEW_APP: after, ROOFTOP_BETWEEN_APP: between } = process.env
if (!mac || !before || !after) { console.error('usage: ROOFTOP_MAC= ROOFTOP_OLD_APP= ROOFTOP_NEW_APP= node tests/iphone-upgrade.mjs'); process.exit(2) }
const [desk, site, pilot] = [47350, 47360, 47370]
const APP = 'gg.rooftop.Rooftop'
const SECRET = 'Le code du portail est 4812'
const shots = join(root, 'dist', 'shots', 'iphone-upgrade')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const on = (line, input) => new Promise((resolve, reject) => {
  const child = spawn('ssh', ['-o', 'BatchMode=yes', mac, line])
  const [out, said] = [[], []]
  child.stdout.on('data', (d) => out.push(d))
  child.stderr.on('data', (d) => said.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`${line.slice(0, 90)}: ${Buffer.concat([...said, ...out]).toString().slice(0, 400)}`)) : resolve(Buffer.concat(out))))
  child.stdin.end(input)
})
const folder = `/tmp/rooftop-upgrade-${process.pid}`

/** The page inside the shell asks for its next order: one at a time. */
let order, answered, asking
const desktop = createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*')
  let body = ''
  for await (const part of req) body += part
  const last = JSON.parse(body || 'null')
  if (last && last.id === order?.id) { const done = answered; order = answered = undefined; done(last) }
  asking?.end('{}')
  asking = res
  if (order) { res.end(JSON.stringify(order)); asking = undefined }
}).listen(pilot, '127.0.0.1')
let count = 0
const ask = async (code) => {
  const said = await Promise.race([new Promise((resolve) => {
    order = { id: ++count, code }
    answered = resolve
    asking?.end(JSON.stringify(order))
    asking = undefined
  }), wait(20_000).then(() => ({ error: 'the page did not answer' }))])
  if (said.error) throw new Error(said.error)
  return said.value
}

/** The words on a screen, read by the Mac: the simulator does not tell what it shows. */
const READER = `import Vision
import Foundation
let r = VNRecognizeTextRequest(); r.recognitionLanguages = ["fr-FR", "en-US"]
try VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1])).perform([r])
for o in r.results ?? [] { print(o.topCandidates(1).first?.string ?? "") }`

await turn([desk])
const r = await startRooftop({ sitePort: site, front: `http://new.localhost:${desk}` })
const relay = spawn('bun', [join(root, 'tests', 'phones-desk.ts'), String(desk), String(r.port)], { stdio: ['ignore', 'pipe', 'inherit'] })
const tunnel = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', ...[desk, site, pilot].flatMap((port) => ['-R', `${port}:127.0.0.1:${port}`]), mac], { stdio: ['ignore', 'ignore', 'inherit'] })
let id
try {
  await new Promise((resolve) => relay.stdout.once('data', resolve))
  await on(`mkdir -p ${folder} && cat > ${folder}/read.swift && swiftc -O ${folder}/read.swift -o ${folder}/read`, READER)
  for (const [name, file] of Object.entries({ before, between, after })) if (file) await on(`mkdir -p ${folder}/${name} && tar xzf - -C ${folder}/${name}`, readFileSync(file))
  id = (await on(`xcrun simctl create 'Rooftop upgrade' 'iPhone 17'`)).toString().trim()
  await on(`xcrun simctl boot ${id}; xcrun simctl bootstatus ${id} -b`)
  const start = (env = '') => on(`SIMCTL_CHILD_ROOFTOP_DEBUG_SITE_URL=http://127.0.0.1:${site} SIMCTL_CHILD_ROOFTOP_DEBUG_FRONT_URL=http://new.localhost:${desk} SIMCTL_CHILD_ROOFTOP_DEBUG_HUB_URL=http://hub.localhost:${desk} ${env} xcrun simctl launch --terminate-running-process ${id} ${APP} -AppleLanguages '(fr)' -AppleLocale fr_FR`)
  const install = (name) => on(`xcrun simctl install ${id} ${folder}/${name}/App.app && xcrun simctl privacy ${id} grant microphone ${APP}`)
  const screen = async (name) => {
    const png = await on(`xcrun simctl io ${id} screenshot --type=png ${folder}/s.png >/dev/null 2>&1; cat ${folder}/s.png`)
    writeFileSync(join(shots, `${name}.png`), png)
    return (await on(`${folder}/read ${folder}/s.png`)).toString()
  }
  const kept = async (key) => (await on(`plutil -extract '${key.replaceAll('.', '\\.')}' raw "$(xcrun simctl get_app_container ${id} ${APP} data)/Library/Preferences/${APP}.plist" || true`)).toString().trim()

  const anna = await r.person('Anna')
  const post = (path, body, cookie) => fetch(`${r.accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: r.accounts.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
  const { token } = await (await post('/auth/sign-in/email-otp', { email: 'mia@example.com', otp: CODE })).json()
  await post('', { name: 'Mia', lang: 'fr' }, `rooftop.session_token=${token}`)

  // ---- before: the shell, with Mia's session where it keeps it, and an encrypted message of hers
  await install('before')
  await start()
  await until(() => ask('1'), 60_000)
  await ask(`localStorage.setItem('rooftop.cookies', JSON.stringify({ 'rooftop.session_token': '${token}' })); setTimeout(() => location.reload(), 300); 1`)
  await wait(3000)
  const mia = await until(() => ask('window.__rooftop?.home.connected && window.__rooftop.home.me'), 60_000)
  check('the shell is signed in', !!mia)
  await ask(`window.__rooftop.home.add('Anna'); 1`)
  await until(() => anna.page.evaluate((one) => window.__rooftop.home.asks.has(one), mia))
  await anna.page.evaluate((one) => { window.__rooftop.home.accept(one) }, mia)
  await until(() => ask(`window.__rooftop.home.friends.has('${anna.id}')`))
  const vault = `(async () => { for (const { name } of await indexedDB.databases()) if (name.startsWith('rooftop-e2ee-state-v1:')) { const db = await new Promise((ok) => { const q = indexedDB.open(name); q.onsuccess = () => ok(q.result) }); const all = await new Promise((ok) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => ok(q.result) }); db.close(); if (all.some((one) => one.recoveryKey && one.vaultUnlocked)) return true } return false })()`
  check('the shell keeps an open vault', !!await until(() => ask(vault), 30_000))
  await ask(`document.querySelector('#mobtab-msgs').click(); 1`)
  await until(() => ask(`(() => { const row = [...document.querySelectorAll('button, [role=button]')].filter((one) => one.offsetParent && /^\\s*Anna\\b/.test(one.innerText ?? '')).at(-1); row?.click(); return !!document.querySelector('#sayinput')?.offsetParent })()`), 15_000)
  await ask(`(() => { const box = document.querySelector('#sayinput'); box.focus(); document.execCommand('insertText', false, ${JSON.stringify(SECRET)}); return 1 })()`)
  await wait(500)
  await ask(`document.querySelector('#say .say-send').click(); 1`)
  const sealed = await until(() => ask(`window.__rooftop.home.talk('${anna.id}').notes.some((n) => n.e2ee && !n.text)`), 20_000)
  await screen('1-shell')
  check('the shell sent an encrypted message', !!sealed)
  // The vault's copy of the conversation's keys leaves a moment after the message.
  await wait(6000)

  const dm = `SIMCTL_CHILD_ROOFTOP_DEBUG_ROUTE='dm:${anna.id}'`
  if (between) {
    await install('between')
    await start()
    check('the app in between signs her out', !!await until(async () => /e-mail|adresse/i.test(await screen('2-between-door')), 40_000))
    await start(`SIMCTL_CHILD_ROOFTOP_DEBUG_SESSION_COOKIE='rooftop.session_token=${token}' ${dm}`)
    await wait(12_000)
    const seen = await screen('2-between')
    check('and her message is locked', /Anna/.test(seen) && !seen.includes('4812'), seen.replaceAll('\n', ' | ').slice(0, 200))
    await on(`xcrun simctl terminate ${id} ${APP}`)
  }

  // ---- after: the update, as the store does it
  await install('after')
  await start(dm)
  const read = await until(async () => { const seen = await screen('3-native'); return seen.includes('4812') && seen }, 50_000)
  check('after the update, still signed in and the encrypted message is read', !!read)
  // The system writes an app's settings down a moment after they change.
  let reads
  await until(async () => { reads = await kept('rooftop.ios.legacyShellReads'); return reads === '99' }, 30_000)
  check('the takeover is over', reads === '99', reads)
  await wait(3000)
  const copies = await on(`grep -rl '${token.slice(0, 24)}' "$(xcrun simctl get_app_container ${id} ${APP} data)/Library/WebKit" | head -3; true`)
  check('and no second copy of the session stays in the old storage', !copies.toString().trim(), copies.toString().trim())
  await start(dm)
  check('still signed in at the next launch', !!await until(async () => (await screen('4-again')).includes('4812'), 40_000))
} finally {
  if (id) await on(`xcrun simctl shutdown ${id}; xcrun simctl delete ${id}; rm -rf ${folder}`).catch(() => undefined)
  tunnel.kill()
  relay.kill()
  desktop.close()
  desktop.closeAllConnections()
  await r.close()
}
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
