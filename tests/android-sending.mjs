// A message with a picture sent from the Android app, photographed in each of its states (docs/sending.md), in French and
// in English: on its way, our trouble, not sent, gone by itself once we are back, no network, and a file refused.
//
//   ROOFTOP_APK=<debug apk> node tests/android-sending.mjs [folder] [--lang=fr] [--sealed: the encrypted part alone] [--serial=emulator-5584]
//
// The emulator is already running (tests/phones.mjs starts it). Only the test app is touched, and its network, given back.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { CODE } from './account-service.mjs'
import { fakeClamd } from './clamd-fake.mjs'
import { startRooftop, turn, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const flag = (name) => args.find((one) => one.startsWith(`--${name}=`))?.split('=')[1]
const out = args.find((one) => !one.startsWith('--')) ?? join(root, 'dist', 'shots', 'sending')
const serial = flag('serial') ?? 'emulator-5584'
const app = 'gg.rooftop.Rooftop.essai'
mkdirSync(out, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const run = (file, list, input) => new Promise((resolve, reject) => {
  const child = spawn(file, list, { stdio: ['pipe', 'pipe', 'pipe'] })
  const [said, bad] = [[], []]
  child.stdout.on('data', (d) => said.push(d))
  child.stderr.on('data', (d) => bad.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`${list.at(-1)}: ${Buffer.concat(bad).toString().slice(0, 300)}`)) : resolve(Buffer.concat(said))))
  child.stdin.end(input)
})
const adb = (list, input) => run(join(process.env.ANDROID_HOME ?? join(homedir(), 'Android', 'Sdk'), 'platform-tools', 'adb'), ['-s', serial, ...list], input)
const shell = async (line) => (await adb(['shell', line])).toString()

const screen = async () => {
  await shell('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml').catch(() => undefined)
  return await shell('cat /sdcard/ui.xml').catch(() => '')
}
const at = async (label) => [...(await screen()).matchAll(new RegExp(`(?:text|content-desc)="${label}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`, 'g'))].at(-1)
const sees = (label, ms = 20_000) => until(() => at(label), ms)
const tap = async (label) => {
  const found = await sees(label)
  if (!found) throw new Error(`no ${label} on the screen`)
  const [, x0, y0, x1, y1] = found.map(Number)
  await shell(`input tap ${(x0 + x1) / 2} ${(y0 + y1) / 2}`)
}
const network = (on) => shell(`svc wifi ${on ? 'enable' : 'disable'}; svc data ${on ? 'enable' : 'disable'}`)

const WORDS = {
  fr: { locale: 'fr-FR', send: 'Envoyer', sending: 'Envoi…', ours: 'Souci de notre côté, ça partira tout seul', failed: 'Pas envoyé · Réessayer', offline: 'En attente de connexion', refused: 'Ce PDF contient des scripts[^"]*', hello: 'On se retrouve au refuge ce soir ?', text: 'La vue depuis le refuge', late: 'Et le sentier du retour', sealed: 'Rien que pour toi', encryption: 'E2EE', encrypt: 'Activer le chiffrement' },
  en: { locale: 'en-US', send: 'Send', sending: 'Sending…', ours: 'Problem on our side, it will send by itself', failed: 'Not sent · Retry', offline: 'Waiting for connection', refused: 'This PDF contains scripts[^"]*', hello: 'Shall we meet at the hut tonight?', text: 'The view from the hut', late: 'And the path back', sealed: 'Just for you', encryption: 'E2EE', encrypt: 'Enable encryption' },
}
/** A sunset over mountains: a picture like those people send. */
const landscape = (hue) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1100"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,28%)"/><stop offset="0.7" stop-color="hsl(${hue + 120},80%,68%)"/></linearGradient></defs><rect width="1600" height="1100" fill="url(#s)"/><circle cx="1100" cy="520" r="90" fill="#fff3d0"/><path d="M0 800 L300 430 L520 690 L820 330 L1200 760 L1400 600 L1600 780 V1100 H0Z" fill="hsl(${hue},35%,24%)"/><path d="M0 960 L420 720 L900 930 L1300 780 L1600 920 V1100 H0Z" fill="hsl(${hue},40%,13%)"/></svg>`)).jpeg({ quality: 88 }).toBuffer()

/** Puts a file on the phone and shares it with the conversation open, as from the gallery. */
async function share(name, bytes, type) {
  const path = `/sdcard/Download/${name}`
  await adb(['shell', `cat > ${path}`], bytes)
  await shell(`content call --uri content://media --method scan_file --arg ${path}`)
  const id = /_id=(\d+)/.exec(await shell(`content query --uri content://media/external/file --projection _id --where "_display_name='${name}'"`))?.[1]
  if (!id) throw new Error(`${name} is not in the phone's files`)
  await shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity -a android.intent.action.SEND -d content://media/external/file/${id} -t ${type} --eu android.intent.extra.STREAM content://media/external/file/${id} --grant-read-uri-permission`)
  if (!await until(async () => (await screen()).includes(name), 15_000)) throw new Error(`${name} did not come above the composer`)
}
const files = ['refuge.jpg', 'sentier.jpg', 'balade.jpg', 'plan.jpg', 'programme.pdf']
const [desk, site] = [47332, 47342]
await turn([desk])
const clamd = await fakeClamd()
const r = await startRooftop({ sitePort: site, front: `http://new.localhost:${desk}`, serverEnv: { ROOFTOP_CLAMD: clamd.address } })
const relay = spawn('bun', [join(root, 'tests', 'phones-desk.ts'), String(desk), String(r.port)], { stdio: ['ignore', 'pipe', 'inherit'] })
try {
  await new Promise((resolve) => relay.stdout.once('data', resolve))
  await adb(['uninstall', app]).catch(() => undefined)
  await adb(['install', '-g', process.env.ROOFTOP_APK])
  await shell('settings put global hide_error_dialogs 1; settings put secure show_ime_with_hard_keyboard 0')
  for (const port of [desk, site]) await adb(['reverse', `tcp:${port}`, `tcp:${port}`])
  const post = (path, body, cookie) => fetch(`${r.accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: r.accounts.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })

  for (const lang of (flag('lang') ?? 'fr,en').split(',')) {
    const w = WORDS[lang]
    const [friend, me] = [await r.person(lang === 'fr' ? 'Anna' : 'Emma'), await r.person(lang === 'fr' ? 'Mia' : 'Lea')]
    await r.befriend(friend, me)
    await friend.page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [me.id, w.hello])
    const { token } = await (await post('/auth/sign-in/email-otp', { email: `${lang === 'fr' ? 'mia' : 'lea'}@example.com`, otp: CODE })).json()
    const cookie = `rooftop.session_token=${token}`
    await post('', { lang }, cookie)
    await wait(1000)
    await me.context.close()

    await shell(`pm clear ${app}; pm grant ${app} android.permission.POST_NOTIFICATIONS; cmd locale set-app-locales ${app} --locales ${w.locale}`)
    const start = (more = '') => shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity --es rooftop_debug_site http://127.0.0.1:${site} --es rooftop_debug_front http://new.localhost:${desk} --es rooftop_debug_cookie '${cookie}' ${more}`)
    const open = () => shell(`am start -W -n ${app}/gg.rooftop.Rooftop.MainActivity --es gg.rooftop.Rooftop.open 'dm:${friend.id}'`)
    await start(); await wait(7000)
    await open()
    check(`${lang}: the conversation is open`, await sees(w.hello.replace('?', '\\?')))
    const photo = async (state) => writeFileSync(join(out, `android-${state}-${lang}.png`), await adb(['exec-out', 'screencap', '-p']))
    const notes = () => friend.page.evaluate((from) => (window.__rooftop.home.talk?.(from)?.notes ?? []).filter((one) => one.from === from).map((one) => ({ text: one.text, files: one.files?.length ?? 0, sealed: !!one.e2ee })), me.id)
    const once = async (name, words, count, sealed = false) => {
      const mine = await until(async () => { const all = (await notes()).filter((one) => one.text === words); return all.length && all }, 15_000) || []
      check(`${lang}: ${name}`, mine.length === 1 && mine[0].files === count && mine[0].sealed === sealed, JSON.stringify(mine))
    }
    const type = async (words) => {
      const field = [...(await screen()).matchAll(/class="android.widget.EditText"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].at(-1).map(Number)
      await shell(`input tap ${(field[1] + field[3]) / 2} ${(field[2] + field[4]) / 2}`)
      await shell(`input text '${words.replaceAll(' ', '%s')}'`)
      // The keyboard put away: the conversation has the whole screen.
      if ((await shell('dumpsys input_method')).includes('mInputShown=true')) await shell('input keyevent 4')
      await wait(700)
    }

    if (!args.includes('--sealed')) {
    // Our outage, from its first second to its end.
    await clamd.stop()
    await share('refuge.jpg', await landscape(255), 'image/jpeg')
    await type(w.text)
    await tap(w.send)
    const sent = Date.now()
    check(`${lang}: in the conversation at once, on its way`, await sees(w.sending, 5000), `${Date.now() - sent} ms`)
    await photo('sending')
    check(`${lang}: after ten seconds, ours`, await sees(w.ours, 25_000), `${Math.round((Date.now() - sent) / 1000)} s`)
    await photo('retrying')
    check(`${lang}: after a minute, not sent`, await sees(w.failed, 75_000), `${Math.round((Date.now() - sent) / 1000)} s`)
    await photo('failed')
    // Left and opened again: it is still there, and leaves by itself.
    await shell(`am force-stop ${app}`)
    await start(); await wait(6000); await open()
    check(`${lang}: still there after a restart`, await sees(w.text))
    await wait(1500)
    await photo('after-restart')
    await clamd.start()
    check(`${lang}: gone by itself once we are back`, await until(async () => { const now = await screen(); return now.includes(w.text) && ![w.sending, w.ours, w.failed].some((s) => now.includes(s)) }, 80_000))
    await wait(1500)
    await photo('sent-after-recovery')
    await once('received once, with its picture', w.text, 1)

    // No network: nobody's failure.
    await share('sentier.jpg', await landscape(150), 'image/jpeg')
    await type(w.late)
    await network(false)
    await wait(2500)
    await tap(w.send)
    check(`${lang}: without a network, waiting for it`, await sees(w.offline, 10_000))
    await wait(500)
    await photo('offline')
    await network(true)
    check(`${lang}: gone when the network is back`, await until(async () => { const now = await screen(); return now.includes(w.late) && ![w.sending, w.offline, w.ours].some((s) => now.includes(s)) }, 60_000))

    await once('received once too', w.late, 1)

    // A file that will never go, with one that will.
    await network(false); await wait(1500)
    await share('plan.jpg', await landscape(200), 'image/jpeg')
    await share('programme.pdf', Buffer.from('%PDF-1.7\n1 0 obj << /S /JavaScript /JS (app.alert(1)) >> endobj\n%%EOF\n'), 'application/pdf')
    await tap(w.send)
    await sees(w.offline, 10_000)
    await network(true)
    check(`${lang}: a refused file says why`, await sees(`programme\\.pdf\\. ${w.refused}`, 60_000))
    await wait(1000)
    await photo('refused')
    // Read aloud as one, whose tap takes it off; for a finger, the button at its foot.
    const [, left, , , foot] = (await at('programme\\.pdf[^"]*')).map(Number)
    await shell(`input tap ${left + 80} ${foot - 60}`)
    check(`${lang}: the rest leaves once it is taken off`, await until(async () => { const now = await screen(); return !now.includes('programme.pdf') && ![w.sending, w.ours, w.failed, w.offline].some((s) => now.includes(s)) }, 60_000))
    await once('received with what was left', '', 1)

    }

    // Between friends, encrypted: the same way, and never in clear.
    await tap(w.encryption); await tap(w.encrypt)
    check(`${lang}: the conversation is encrypted`, await until(() => friend.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), me.id), 15_000))
    await wait(1000)
    if (!await at(w.send)) await shell('input keyevent 4') // its sheet, when it is still open
    await network(false); await wait(1500)
    await share('balade.jpg', await landscape(20), 'image/jpeg')
    await type(w.sealed)
    await tap(w.send)
    check(`${lang}: encrypted, it waits the same way`, await sees(w.offline, 10_000))
    await network(true)
    // Its words are for the two of them: here it is told by its seal.
    const sealed = async () => (await notes()).filter((one) => one.sealed)
    await until(async () => (await sealed()).length, 60_000)
    await wait(3000)
    const all = await sealed()
    check(`${lang}: encrypted, received once, with its picture`, all.length === 1 && all[0].files === 1, JSON.stringify(await notes()))
    check(`${lang}: and gone from what waits`, await until(async () => { const now = await screen(); return now.includes(w.sealed) && ![w.sending, w.offline, w.ours, w.failed].some((s) => now.includes(s)) }, 20_000))
    if (failures.length) await photo('stopped')
    await friend.context.close()
  }
} catch (error) {
  check('stopped', false, String(error?.stack ?? error).slice(0, 900))
  await adb(['exec-out', 'screencap', '-p']).then((png) => writeFileSync(join(out, 'stopped.png'), png)).catch(() => undefined)
} finally {
  await network(true).catch(() => undefined)
  await shell(`${files.map((name) => `content delete --uri content://media/external/file --where "_display_name='${name}'"; rm -f /sdcard/Download/${name}`).join('; ')}; rm -f /sdcard/ui.xml; am force-stop ${app}`).catch(() => undefined)
  relay.kill()
  await r.close()
  await clamd.stop().catch(() => undefined)
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
