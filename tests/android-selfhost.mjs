// The Android app against self-hosted servers, as their people use it: with no Rooftop account at all, then with one.
//
//   ROOFTOP_APK=<debug apk> node tests/android-selfhost.mjs [--only=own,back,both,member,looks]
//
// own     no Rooftop account: in from the sign-in page with the owner's link, an account made on the server, a message,
//         the app closed and opened.
// back    no Rooftop account: an account one already has there, a wrong password, a session that ended, the server removed.
// both    from one's own servers to a Rooftop account, and the servers stay.
// member  a Rooftop account: a server with a password asks for an account of its own, and the Rooftop one stays home.
//
// looks   the same pages on a small phone with large letters, in German, Arabic and Japanese: photos to look at.
//
// ROOFTOP_PHONE names an emulator already running (emulator-5590); without it, one is started and stopped here.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CODE, startAccounts } from './account-service.mjs'
import { freePort, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const option = (name) => process.argv.find((flag) => flag.startsWith(`--${name}=`))?.slice(name.length + 3)
const only = option('only')?.split(',')
const wanted = (name) => !only || only.includes(name)
const shots = join(root, 'dist', 'shots', 'phones', 'android-selfhost')
mkdirSync(shots, { recursive: true })
if (!process.env.ROOFTOP_APK) { console.error('ROOFTOP_APK names the debug build'); process.exit(2) }
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name); return ok }
const run = (file, args) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const [out, said] = [[], []]
  child.stdout.on('data', (d) => out.push(d))
  child.stderr.on('data', (d) => said.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`${file} ${args.at(-1)}: ${Buffer.concat(said).toString().slice(0, 400)}`)) : resolve(Buffer.concat(out))))
})

// ---- the phone

const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Android', 'Sdk')
const serial = process.env.ROOFTOP_PHONE ?? 'emulator-5592'
const app = 'gg.rooftop.Rooftop.essai'
const adb = (...args) => run(join(sdk, 'platform-tools', 'adb'), ['-s', serial, ...args])
const shell = async (line) => (await adb('shell', line)).toString()
const unquoted = (text) => text.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))

/** What is on the screen: its words, its fields, and where each one is. */
async function look() {
  const xml = await shell('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml; rm -f /sdcard/ui.xml').catch(() => '')
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const of = (name) => unquoted(new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? '')
    const [x0, y0, x1, y1] = [...of('bounds').matchAll(/\d+/g)].map(Number)
    return { text: of('text'), name: of('content-desc'), field: of('class').endsWith('EditText'), x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: x1 - x0, height: y1 - y0 }
  })
}
const fields = (screen) => screen.filter((one) => one.field).length
const says = (screen, words) => screen.some((one) => one.text.includes(words) || one.name.includes(words))
/** Waits for these words, and gives the screen that has them. */
const sees = (words, ms = 20_000) => until(async () => { const screen = await look(); return says(screen, words) && screen }, ms)
const tap = ({ x, y }) => shell(`input tap ${x} ${y}`)
/** The last on the screen that says exactly this: a button comes after the title of the same words. */
const press = async (words) => {
  const at = await until(async () => (await look()).findLast((one) => one.text === words || one.name === words))
  if (!at) throw new Error(`no « ${words} » on the screen: ${(await look()).map((one) => one.text || one.name).filter(Boolean).join(' | ').slice(0, 400)}`)
  await tap(at)
}
/** Types in the nth field of the page, in place of what it held. */
const type = async (nth, text) => {
  const field = await until(async () => (await look()).filter((one) => one.field)[nth])
  if (!field) throw new Error(`no field ${nth}`)
  await tap(field)
  await shell(`input keyevent KEYCODE_MOVE_END; input keyevent --longpress ${Array(field.text.length).fill('KEYCODE_DEL').join(' ')}; input text '${text.replaceAll(' ', '%s')}'`)
}
const shot = async (name) => writeFileSync(join(shots, `${name}.png`), await adb('exec-out', 'screencap', '-p'))

let emulator
if (!process.env.ROOFTOP_PHONE) {
  emulator = spawn(join(sdk, 'emulator', 'emulator'), ['-avd', process.env.ROOFTOP_AVD ?? 'Rooftop_Pixel', '-port', serial.slice(9), '-read-only', '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot'], { stdio: 'ignore' })
  if (!await until(async () => (await shell('getprop sys.boot_completed')).trim() === '1', 240_000)) throw new Error('the emulator did not start')
  await until(async () => Number((await shell('cat /proc/loadavg')).split(' ')[0]) < 4, 45_000)
}

// ---- the servers

const servers = []
/** A self-hosted server as its owner starts it, with nothing of Rooftop's. */
async function selfHosted(password = '') {
  const work = mkdtempSync(join(tmpdir(), 'rooftop-own-'))
  const [port, tcp, udp] = [await freePort(), await freePort(), await freePort()]
  const data = join(work, 'data')
  let said = ''
  let server
  const start = async () => {
    server = spawn('bun', [join(root, 'server', 'main.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: work, HOST: '127.0.0.1', PORT: String(port), ROOFTOP_PASSWORD: password, ROOFTOP_DATA: data, ROOFTOP_MEDIA_TCP: String(tcp), ROOFTOP_MEDIA_UDP: String(udp), ROOFTOP_MEDIA_IP: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    server.stdout.on('data', (chunk) => { said += chunk })
    if (!await until(async () => (await fetch(`http://127.0.0.1:${port}/api/info`)).ok)) throw new Error('the self-hosted server did not start')
  }
  const stop = async () => { const gone = new Promise((resolve) => server.once('exit', resolve)); server.kill(); await Promise.race([gone, wait(5000)]); server.kill('SIGKILL') }
  await start()
  await adb('reverse', `tcp:${port}`, `tcp:${port}`)
  const link = await until(async () => /http:\/\/\S+#owner=[\w-]+/.exec(said)?.[0])
  /** What its database holds, read or changed while it sleeps. */
  const inData = (work) => {
    for (const file of readdirSync(data, { recursive: true }).filter((file) => /\.(db|sqlite)$/.test(String(file)))) {
      const db = new DatabaseSync(join(data, String(file)))
      try { if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'account_sessions'").get()) return work(db) } finally { db.close() }
    }
    throw new Error(`no accounts in ${data}`)
  }
  /** Someone who made an account there before, from a computer. */
  const account = async (email, password, name) => {
    const ask = (path, body, cookie = '') => fetch(`http://localhost:${port}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://localhost:${port}`, cookie }, body: JSON.stringify(body) })
    const made = await ask('/auth/password/sign-up', { email, password })
    const [session] = made.headers.getSetCookie()
    if (!session) throw new Error(`no account made: ${made.status} ${await made.text()}`)
    await ask('', { name }, session.split(';')[0])
  }
  const one = { address: `localhost:${port}`, link, account, start, stop, inData, end: async () => { await stop(); rmSync(work, { recursive: true, force: true }) } }
  servers.push(one)
  return one
}

const accounts = await startAccounts()
const site = new URL(accounts.url).port
const open = (cookie) => shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity --es rooftop_debug_site http://127.0.0.1:${site} --es rooftop_debug_front http://127.0.0.1:${site}${cookie ? ` --es rooftop_debug_cookie '${cookie}'` : ''}`)
/** As from its icon: what the phone kept, and nothing said by the test. */
const again = async () => { await shell(`am force-stop ${app}`); await shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity`) }
const fresh = async (locale = 'fr-FR') => {
  await shell(`pm clear ${app}`)
  await shell(`pm grant ${app} android.permission.POST_NOTIFICATIONS; cmd locale set-app-locales ${app} --locales ${locale}`)
}

const ONLY = 'Self-hosted server only?'
const PASSWORD = 'correct horse'
try {
  await adb('uninstall', app).catch(() => undefined)
  await adb('install', '-g', process.env.ROOFTOP_APK)
  await shell(`wm size reset; wm density reset; settings put system font_scale 1.0; settings put global hide_error_dialogs 1; settings put global window_animation_scale 0; settings put global transition_animation_scale 0; settings put global animator_duration_scale 0; settings put secure show_ime_with_hard_keyboard 0; svc power stayon true; wm dismiss-keyguard`)
  await adb('reverse', `tcp:${site}`, `tcp:${site}`)

  if (wanted('own')) {
    const clan = await selfHosted()
    await fresh()
    await open()
    check('the sign-in page offers a server of one\'s own', !!await sees('Serveur auto-hébergé uniquement ?'))
    await shot('1-sign-in')
    await press('Serveur auto-hébergé uniquement ?')
    await sees('Adresse du serveur')
    await shot('2-address')
    await type(0, clan.link)
    await press('Continuer')
    const card = await sees(clan.address)
    check('its owner is offered to make an account on it', !!card && says(card, 'Créer un compte') && fields(card) === 3)
    await type(0, 'ganon@example.com')
    await type(1, PASSWORD)
    await type(2, 'Ganon')
    await shot('3-account')
    await press('Créer un compte')
    const inside = await sees('général', 30_000)
    check('and is in, with no Rooftop account', !!inside)
    await shot('4-server')
    check('the server knows them', clan.inData((db) => db.prepare('SELECT name FROM account_users').get()?.name) === 'Ganon')
    check('only what works without a Rooftop account is offered', says(inside, 'Serveurs') && says(inside, 'Profil') && !says(inside, 'Accueil') && !says(inside, 'Messages'))
    await press('général')
    await until(async () => fields(await look()) === 1)
    await type(0, 'bonsoir')
    await press('Envoyer')
    check('a message goes', !!await until(async () => { const now = await look(); return now.some((one) => !one.field && one.text.includes('bonsoir')) }))
    await shot('5-message')
    await again()
    check('opened again, the app goes straight to the server', !!await sees('général', 30_000))
    await press('Profil')
    check('the profile offers to sign in to Rooftop', !!await sees('Se connecter à rooftop.gg'))
    await shot('6-profile')
  }

  if (wanted('back')) {
    const clan = await selfHosted()
    await clan.account('ganon@example.com', PASSWORD, 'Ganon')
    await fresh()
    await open()
    await press('Serveur auto-hébergé uniquement ?')
    await type(0, `http://${clan.address}`)
    await press('Continuer')
    const card = await sees(clan.address)
    check('whoever has an account signs in first', !!card && fields(card) === 2)
    await type(0, 'ganon@example.com')
    await type(1, 'wrong horse')
    await press('Se connecter')
    check('a wrong password is said', !!await sees('E-mail ou mot de passe incorrect.'))
    await shot('7-wrong-password')
    await type(1, PASSWORD)
    await press('Se connecter')
    check('the right one opens', !!await sees('général', 30_000))

    await shell(`am force-stop ${app}`)
    await clan.stop()
    clan.inData((db) => db.exec('DELETE FROM account_sessions'))
    await clan.start()
    await again()
    const over = await sees('Connecte-toi à ton compte local sur ce serveur.', 30_000)
    check('a session that ended says so, and asks to sign in', !!over && !says(over, 'identity') && fields(over) === 2)
    await shot('8-session-over')
    await shell('input keyevent 4')
    const closed = await sees('Connecte-toi à ton compte local sur ce serveur.')
    check('left for later, the server still says why', !!closed && fields(closed) === 0 && says(closed, 'Se connecter'))
    await shot('9-turned-away')
    // A finger held on it, in the rail.
    const held = closed.find((one) => one.x < 150 && one.name.includes('My server'))
    await shell(`input swipe ${held.x} ${held.y} ${held.x} ${held.y} 900`)
    await press('Retirer ce serveur')
    check('the last server removed, back to the sign-in page', !!await sees('Serveur auto-hébergé uniquement ?'))
  }

  if (wanted('both')) {
    const clan = await selfHosted()
    await clan.account('ganon@example.com', PASSWORD, 'Ganon')
    await fresh()
    await open()
    await press('Serveur auto-hébergé uniquement ?')
    await type(0, `http://${clan.address}`)
    await press('Continuer')
    await until(async () => fields(await look()) === 2)
    await type(0, 'ganon@example.com')
    await type(1, PASSWORD)
    await press('Se connecter')
    await sees('général', 30_000)
    await press('Profil')
    await press('Se connecter à rooftop.gg')
    check('and the way back to one\'s servers stays there', !!await sees('Retourner à mes serveurs'))
    await type(0, 'ganon@example.com')
    await press('Continuer')
    await sees('Renvoyer')
    await type(0, CODE)
    await sees('Choisis ton pseudo')
    await type(0, 'GanonRooftop')
    await press('Entrer sur Rooftop')
    await sees('Messages', 30_000)
    await press('Serveurs')
    check('signed in to Rooftop too, the server is still there', !!await sees('My server', 30_000) && says(await look(), 'Messages'))
    await shot('6-both')
  }

  if (wanted('member')) {
    const locked = await selfHosted('s3cr3t')
    const rooftop = (path, body, cookie = '') => fetch(`${accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: accounts.url, cookie }, body: JSON.stringify(body) })
    const { token } = await (await rooftop('/auth/sign-in/email-otp', { email: 'mia@example.com', otp: CODE })).json()
    const cookie = `rooftop.session_token=${token}`
    await rooftop('', { name: 'Mia' }, cookie)
    await fresh()
    await open(cookie)
    await press('Serveurs')
    await press('Ajouter un serveur')
    await until(async () => fields(await look()) === 2)
    await type(1, `http://${locked.address}`)
    await press('Rejoindre')
    const card = await sees(locked.address)
    check('a server with a password asks for an account of its own, and for its password', !!card && says(card, 'Compte local isolé') && fields(card) === 3)
    await press('Créer un compte')
    await until(async () => fields(await look()) === 4)
    await type(0, 'mia@example.com')
    await type(1, PASSWORD)
    await type(2, 'Mia')
    await type(3, 'nope')
    await shot('10-member-account')
    await press('Créer un compte')
    const refused = await until(async () => { const now = await look(); return fields(now) === 1 && now }, 30_000)
    check('a wrong server password is asked again, the account being made', !!refused && says(refused, 'Mot de passe') && !says(refused, 'Compte local isolé'))
    await shot('11-server-password')
    await type(0, 's3cr3t')
    await press('Se connecter')
    check('the right one opens', !!await sees('général', 30_000))
    await shot('12-member-in')
    check('the Rooftop account stays signed in', says(await look(), 'Messages'))
    check('and was never told to the server', locked.inData((db) => db.prepare('SELECT count(*) AS n FROM account_users').get().n) === 1)
  }

  if (wanted('looks')) {
    const clan = await selfHosted()
    await shell('wm size 720x1280; wm density 320; settings put system font_scale 1.3')
    for (const code of option('in')?.split(',') ?? ['de', 'ar', 'ja']) {
      const said = JSON.parse(readFileSync(join(root, 'shared', 'lang', `${code}.json`), 'utf8'))
      const words = (english) => said[english] ?? english
      await fresh(code)
      await open()
      check(`${code}: the way in is in sight on a small phone with large letters`, !!await sees(words(ONLY)))
      await shot(`${code}-1-sign-in`)
      await press(words(ONLY))
      await until(async () => fields(await look()) === 1)
      await shot(`${code}-2-address`)
      await type(0, clan.link)
      await shell('input keyevent 66')
      const card = await until(async () => { const now = await look(); return fields(now) >= 2 && now })
      check(`${code}: the card opens on a small phone`, !!card)
      await shot(`${code}-3-account`)
    }
  }

  const crash = (await shell('logcat -d -b crash')).split('\n').filter((line) => line.includes(app)).slice(0, 1).join('')
  check('the app never crashed', !crash, crash.slice(0, 200))
} catch (error) {
  await shot('stopped').catch(() => undefined)
  check('stopped', false, String(error?.stack ?? error).slice(0, 700))
} finally {
  await shell(`am force-stop ${app}; wm size reset; wm density reset; settings put system font_scale 1.0`).catch(() => undefined)
  for (const one of servers) await one.end()
  accounts.close()
  if (emulator) { await adb('emu', 'kill').catch(() => emulator.kill()); await wait(3000); emulator.kill('SIGKILL') }
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
