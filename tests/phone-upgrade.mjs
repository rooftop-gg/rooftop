// Someone updates Rooftop on an Android phone, from the web shell of before 2786 to the native app: still signed in, and
// their encrypted messages still readable, without a code nor a recovery key to type.
//
//   ROOFTOP_OLD_APK=<shell> ROOFTOP_NEW_APK=<native> node tests/phone-upgrade.mjs --on=<serial of an emulator>
//
// With ROOFTOP_BETWEEN_APK, a native app from before the takeover comes in between: it signs Mia out and locks her vault,
// she signs in by hand, and the next update opens the vault.
//
// All are debug builds named gg.rooftop.Rooftop (no .essai), signed with the same key, and built for the addresses below:
// the shell with ROOFTOP_DEV=1 and ROOFTOP_TEST_CONFIG, the native app with -ProoftopSiteUrl and -ProoftopFrontUrl.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CODE } from './account-service.mjs'
import { startRooftop, turn, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const serial = process.argv.find((flag) => flag.startsWith('--on='))?.slice(5)
const { ROOFTOP_OLD_APK: before, ROOFTOP_NEW_APK: after, ROOFTOP_BETWEEN_APK: between } = process.env
// Under the real app's name: on someone's own phone, this would erase their Rooftop.
if (!serial?.startsWith('emulator-') || !before || !after) { console.error('usage: ROOFTOP_OLD_APK= ROOFTOP_NEW_APK= node tests/phone-upgrade.mjs --on=emulator-<port>'); process.exit(2) }
const [desk, site, devtools] = [47350, 47360, 47370]
const APP = 'gg.rooftop.Rooftop'
const SECRET = 'Le code du portail est 4812'
const shots = join(root, 'dist', 'shots', 'phone-upgrade')
mkdirSync(shots, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const adb = (...args) => new Promise((resolve, reject) => {
  const child = spawn(join(process.env.ANDROID_HOME ?? join(homedir(), 'Android', 'Sdk'), 'platform-tools', 'adb'), ['-s', serial, ...args])
  const [out, said] = [[], []]
  child.stdout.on('data', (d) => out.push(d))
  child.stderr.on('data', (d) => said.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`adb ${args.join(' ').slice(0, 80)}: ${Buffer.concat([...said, ...out]).toString().slice(0, 300)}`)) : resolve(Buffer.concat(out))))
})
const shell = async (line) => (await adb('shell', line)).toString()
const photo = async (name) => writeFileSync(join(shots, `${name}.png`), await adb('exec-out', 'screencap', '-p'))
const start = (args = '') => shell(`am start -W -n ${APP}/gg.rooftop.Rooftop.MainActivity ${args}`)
const screen = async () => { await shell('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml'); return shell('cat /sdcard/ui.xml') }

/** The page inside the shell, spoken to as a browser's tab. */
async function shellPage() {
  const tab = await until(async () => {
    const socket = /@(webview_devtools_remote_\d+)/.exec(await shell('cat /proc/net/unix'))?.[1]
    await adb('forward', `tcp:${devtools}`, `localabstract:${socket}`)
    return (await (await fetch(`http://127.0.0.1:${devtools}/json`)).json()).find((one) => one.url.startsWith('https://localhost'))
  }, 30_000)
  if (!tab) throw new Error('the shell opened no page')
  const line = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { line.onopen = resolve; line.onerror = reject })
  let count = 0
  const waiting = new Map()
  line.onmessage = ({ data }) => { const { id, result } = JSON.parse(data); waiting.get(id)?.(result) }
  return {
    ask: async (expression) => {
      const said = await new Promise((resolve) => { count += 1; waiting.set(count, resolve); line.send(JSON.stringify({ id: count, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } })) })
      if (said.exceptionDetails) throw new Error(said.exceptionDetails.exception?.description ?? said.exceptionDetails.text)
      return said.result.value
    },
    close: () => line.close(),
  }
}

await turn([desk])
const r = await startRooftop({ sitePort: site, front: `http://new.localhost:${desk}` })
const relay = spawn('bun', [join(root, 'tests', 'phones-desk.ts'), String(desk), String(r.port)], { stdio: ['ignore', 'pipe', 'inherit'] })
try {
  await new Promise((resolve) => relay.stdout.once('data', resolve))
  const anna = await r.person('Anna')
  const post = (path, body, cookie) => fetch(`${r.accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: r.accounts.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
  const { token } = await (await post('/auth/sign-in/email-otp', { email: 'mia@example.com', otp: CODE })).json()
  await post('', { name: 'Mia', lang: 'fr' }, `rooftop.session_token=${token}`)

  // ---- before: the shell, with Mia's session where it keeps it, and an encrypted message of hers
  await adb('uninstall', APP).catch(() => undefined)
  await adb('install', '-g', before)
  for (const port of [desk, site]) await adb('reverse', `tcp:${port}`, `tcp:${port}`)
  await shell('settings put global hide_error_dialogs 1')
  await start()
  let page = await shellPage()
  await page.ask(`localStorage.setItem('rooftop.cookies', JSON.stringify({ 'rooftop.session_token': '${token}' })); setTimeout(() => location.reload(), 50); 1`)
  await wait(3000)
  page.close()
  page = await shellPage()
  const mia = await until(() => page.ask('window.__rooftop?.home.connected && window.__rooftop.home.me'), 30_000)
  check('the shell is signed in', !!mia)
  await page.ask(`window.__rooftop.home.add('Anna')`)
  await until(() => anna.page.evaluate((id) => window.__rooftop.home.asks.has(id), mia))
  await anna.page.evaluate((id) => window.__rooftop.home.accept(id), mia)
  await until(() => page.ask(`window.__rooftop.home.friends.has('${anna.id}')`))
  await photo('1-shell')
  const vault = `(async () => { for (const { name } of await indexedDB.databases()) if (name.startsWith('rooftop-e2ee-state-v1:')) { const db = await new Promise((ok) => { const q = indexedDB.open(name); q.onsuccess = () => ok(q.result) }); const all = await new Promise((ok) => { const q = db.transaction('kv').objectStore('kv').getAll(); q.onsuccess = () => ok(q.result) }); db.close(); if (all.some((one) => one.recoveryKey && one.vaultUnlocked)) return true } return false })()`
  check('the shell keeps an open vault', !!await until(() => page.ask(vault), 30_000))
  // Written as a finger does: the conversation, the words, the button.
  await page.ask(`document.querySelector('#mobtab-msgs').click(); 1`)
  await until(() => page.ask(`(() => { const row = [...document.querySelectorAll('button, [role=button]')].filter((one) => one.offsetParent && /^\\s*Anna\\b/.test(one.innerText ?? '')).at(-1); row?.click(); return !!document.querySelector('#sayinput')?.offsetParent })()`), 15_000)
  await page.ask(`(() => { const box = document.querySelector('#sayinput'); box.focus(); document.execCommand('insertText', false, ${JSON.stringify(SECRET)}); return 1 })()`)
  await wait(500)
  await page.ask(`document.querySelector('#say .say-send').click(); 1`)
  const sealed = await until(() => page.ask(`window.__rooftop.home.talk('${anna.id}').notes.some((n) => n.e2ee && !n.text)`), 20_000)
  await photo('2-shell-message')
  check('the shell sent an encrypted message', !!sealed)
  // The vault's copy of the conversation's keys leaves a moment after the message.
  await wait(6000)
  page.close()
  await shell('input keyevent 3')
  await wait(1500)

  if (between) {
    await adb('install', '-r', '-g', between)
    await start()
    check('the app in between signs her out', !!await until(async () => /class="android.widget.EditText"/.test(await screen()), 40_000))
    await start(`--es rooftop_debug_site http://127.0.0.1:${site} --es rooftop_debug_front http://new.localhost:${desk} --es rooftop_debug_cookie 'rooftop.session_token=${token}'`)
    await until(async () => /text="Messages"/.test(await screen()), 40_000)
    await wait(4000)
    await start(`--es gg.rooftop.Rooftop.open 'dm:${anna.id}'`)
    const locked = await until(async () => /Unlock key vault|Déverrouiller le coffre/.test(await screen()), 30_000)
    await photo('3-between')
    check('and her message is locked', !!locked)
    await shell(`am force-stop ${APP}`)
  }

  // ---- after: the update, as the store does it
  await adb('install', '-r', '-g', after)
  await start()
  const home = await until(async () => { const seen = await screen(); return /text="Messages"/.test(seen) && seen }, 40_000)
  await photo('3-native')
  check('after the update, still signed in', !!home)
  await wait(4000)
  await start(`--es gg.rooftop.Rooftop.open 'dm:${anna.id}'`)
  const readable = await until(async () => (await screen()).includes(SECRET), 30_000)
  await photo('4-native-message')
  check('after the update, the encrypted message is read', !!readable)
  const left = await shell(`run-as ${APP} sh -c 'grep -rl rooftop.session_token app_webview | head -3; grep legacy_shell shared_prefs/rooftop_native_prefs.xml'`)
  check('the takeover is over', /legacy_shell_reads" value="99"/.test(left), left.trim())
  await shell(`am force-stop ${APP}`)
  await start()
  check('and still signed in at the next launch', !!await until(async () => /text="Messages"/.test(await screen()), 40_000))
} finally {
  await adb('uninstall', APP).catch(() => undefined)
  await adb('forward', '--remove', `tcp:${devtools}`).catch(() => undefined)
  relay.kill()
  await r.close()
}
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
