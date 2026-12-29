// What the iPhone app shows of a message on its way (docs/sending.md), against a file check that hangs, stops and comes
// back, and a line that is cut: on the simulator, in French and in English. The photos are looked at by a person; what
// must be true whatever the look (written once, nothing lost when the app is closed) is checked here.
//
//   ROOFTOP_APP=<App.app for the simulator> node tests/phones-sending.mjs [--out=<folder>] [--lang=fr] [--only=sending,offline]
//
// ROOFTOP_MAC names the Mac that holds the simulator, over ssh, as in tests/phones.mjs. Needs `npm run build:web` and
// the server built. Everything it talks to is thrown away at the end.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CODE } from './account-service.mjs'
import { fakeClamd } from './clamd-fake.mjs'
import { startRooftop, turn, until, wait } from './harness.mjs'

const root = new URL('..', import.meta.url).pathname
const flag = (name) => process.argv.find((one) => one.startsWith(`--${name}=`))?.slice(name.length + 3)
const out = flag('out') ?? join(root, 'dist', 'shots', 'phones', 'sending')
const languages = flag('lang')?.split(',') ?? ['fr', 'en']
const only = flag('only')?.split(',')
const wanted = (...names) => !only || names.some((name) => only.includes(name))
mkdirSync(out, { recursive: true })
const failures = []
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failures.push(name) }
const run = (file, args, { input } = {}) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const [said, wrong] = [[], []]
  child.stdout.on('data', (d) => said.push(d))
  child.stderr.on('data', (d) => wrong.push(d))
  child.once('error', reject)
  child.once('close', (code) => (code ? reject(new Error(`${file}: ${Buffer.concat(wrong).toString().slice(0, 400)}`)) : resolve(Buffer.concat(said))))
  child.stdin.end(input)
})
const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`
const mac = process.env.ROOFTOP_MAC
const on = (line, options) => (mac ? run('ssh', ['-o', 'BatchMode=yes', mac, line], options) : run('sh', ['-c', line], options))
const sim = async (line) => (await on(`xcrun simctl ${line}`)).toString()

const [desk, site] = [47331, 47341]
await turn([desk])
const clamd = await fakeClamd()
/** The file check takes the file and never answers: an upload that lasts. */
const hanging = async () => {
  await clamd.stop()
  const open = new Set()
  const server = createServer((socket) => { open.add(socket); socket.on('error', () => {}); socket.resume() })
  await new Promise((resolve) => server.listen(Number(clamd.address.split(':')[1]), '127.0.0.1', resolve))
  return () => new Promise((resolve) => { for (const socket of open) socket.destroy(); server.close(resolve) })
}
const r = await startRooftop({ sitePort: site, front: `http://new.localhost:${desk}`, serverEnv: { ROOFTOP_CLAMD: clamd.address } })
let relay
const lineUp = async () => {
  relay = spawn('bun', [join(root, 'tests', 'phones-desk.ts'), String(desk), String(r.port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  await until(async () => (await fetch(`http://127.0.0.1:${desk}/api/info`)).ok)
}
const lineCut = () => new Promise((resolve) => { relay.once('exit', resolve); relay.kill('SIGKILL') })

const app = 'gg.rooftop.Rooftop'
const folder = `/tmp/rooftop-photos-${desk}/App.app`
let [tunnel, id] = []
try {
  await lineUp()
  // A friend for each language: a conversation holds one alone.
  const friends = { fr: await r.person('Anna'), en: await r.person('Emma') }
  const theo = await r.person('Theo')
  const mia = await r.person('Mia')
  const post = (path, body, cookie) => fetch(`${r.accounts.url}/account${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: r.accounts.url, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
  const { token } = await (await post('/auth/sign-in/email-otp', { email: 'mia@example.com', otp: CODE })).json()
  const cookie = `rooftop.session_token=${token}`
  for (const [lang, words] of [['fr', 'Salut Mia !'], ['en', 'Hi Mia!']]) {
    await r.befriend(friends[lang], mia)
    await friends[lang].page.evaluate(([to, words]) => window.__rooftop.home.say(to, words), [mia.id, words])
  }
  await r.befriend(theo, mia)
  await wait(1000)
  await mia.context.close()

  // ---- the simulator, a phone of our own
  id = /Rooftop photos \(([0-9A-F-]{36})\)/.exec(await sim('list devices available'))?.[1] ?? (await sim(`create 'Rooftop photos' 'iPhone 17'`)).trim()
  if (mac) {
    tunnel = spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-R', `${desk}:127.0.0.1:${desk}`, '-R', `${site}:127.0.0.1:${site}`, mac], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (!await until(async () => /"signedIn"/.test((await on(`curl -s -m 3 http://127.0.0.1:${site}/account`)).toString()), 10_000)) throw new Error('the Mac does not reach the test server')
  }
  await on(`mkdir -p ${folder} && tar xzf - -C ${folder}`, { input: await run('tar', ['czf', '-', '--exclude=._*', '-C', process.env.ROOFTOP_APP, '.']) })
  // Plain requests to names under localhost: allowed in this copy alone, never in the app that ships.
  await on(`plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true,"NSExceptionDomains":{"localhost":{"NSIncludesSubdomains":true,"NSExceptionAllowsInsecureHTTPLoads":true}}}' ${folder}/Info.plist && codesign -f -s - --preserve-metadata=entitlements ${folder}`)
  await sim(`boot ${id}`).catch(() => { /* already up */ })
  await sim(`bootstatus ${id} -b`)
  await sim(`status_bar ${id} override --time 10:24 --batteryState discharging --batteryLevel 100 --wifiBars 3 --cellularMode active --cellularBars 4`)
  await sim(`ui ${id} appearance dark`)
  /** A phone that never had the app: the Keychain outlives it. */
  const fresh = async () => {
    await sim(`uninstall ${id} ${app}`).catch(() => { /* not there */ })
    await sim(`keychain ${id} reset`)
    await sim(`install ${id} ${quoted(folder)}`)
  }
  const env = (more) => Object.entries(more).map(([name, value]) => `SIMCTL_CHILD_ROOFTOP_DEBUG_${name}=${quoted(value)}`).join(' ')
  const open = (lang, route) => on(`${env({ SITE_URL: `http://127.0.0.1:${site}`, FRONT_URL: `http://new.localhost:${desk}`, HUB_URL: `http://hub.localhost:${desk}`, SESSION_COOKIE: cookie, ROUTE: route })} xcrun simctl launch --terminate-running-process ${id} ${app} -AppleLanguages '(${lang})' -AppleLocale ${lang === 'fr' ? 'fr_FR' : 'en_US'} -rooftop.ios.themeChoice obsidian`)
  const photo = async (state, lang) => {
    let png
    await until(async () => (png = await on(`f=/tmp/rooftop-sending-${desk}.png; xcrun simctl io ${id} screenshot --type=png $f >/dev/null 2>&1 && cat $f && rm $f`)).length > 0, 15_000)
    writeFileSync(join(out, `iphone-${state}-${lang}.png`), png)
    console.log(`     iphone-${state}-${lang}.png`)
  }
  // A message that leaves before the conversation is there: the list once laid itself out for ever.
  if (wanted('first-launch')) {
    const busy = []
    for (let n = 0; n < 24; n += 1) {
      await fresh()
      await open('fr', `send:picture:${theo.id}`)
      await wait(7000)
      const pid = /^(\d+)\s.*gg\.rooftop\.Rooftop\[/m.exec(await sim(`spawn ${id} launchctl list`))?.[1]
      const load = async () => (pid ? Number((await on(`ps -o %cpu= -p ${pid}`)).toString().trim().replace(',', '.')) : 100)
      // A slow start ends; a loop does not.
      let part = await load()
      if (part >= 60) { await wait(6000); part = await load() }
      if (part >= 60 && pid) writeFileSync(join(out, `stuck-${n}.txt`), await on(`sample ${pid} 2 -mayDie -file /tmp/stuck.txt >/dev/null 2>&1; cat /tmp/stuck.txt; rm -f /tmp/stuck.txt`))
      busy.push(part)
    }
    check(`a first launch that sends at once is never stuck (processor: ${busy.join(', ')} %)`, busy.every((part) => part < 60))
  }

  for (const lang of languages) {
    await post('', { lang }, cookie)
    await fresh()
    const anna = friends[lang]
    /** How many messages the server wrote from Mia to her: her own page loses its line with the phone's. */
    const got = async () => {
      const kept = new DatabaseSync(join(r.work, 'server', 'home', 'home.db'), { readOnly: true })
      try { return kept.prepare('SELECT count(*) AS n FROM notes WHERE author = ? AND ? IN (one, other)').get(mia.id, anna.id).n } finally { kept.close() }
    }
    if (wanted('sending', 'retrying', 'failed', 'sent-after-recovery')) {
      const before = await got()
      const release = await hanging()
      await open(lang, `send:picture:${anna.id}`)
      await wait(9000)
      await photo('sending', lang)
      await release()
      await wait(15_000)
      await photo('retrying', lang)
      await wait(50_000)
      await photo('failed', lang)
      check(`${lang}: nothing written while files cannot be checked`, await got() === before)
      await clamd.start()
      check(`${lang}: it leaves by itself once they can`, await until(async () => await got() > before, 70_000))
      await wait(4000)
      await photo('sent-after-recovery', lang)
      check(`${lang}: written once`, await got() === before + 1)
    }
    if (wanted('offline')) {
      const before = await got()
      const release = await hanging()
      await open(lang, `send:picture:${anna.id}`)
      await wait(9000)
      await lineCut()
      await wait(16_000)
      await photo('offline', lang)
      await release()
      await clamd.start()
      await sim(`terminate ${id} ${app}`)
      await lineUp()
      await open(lang, `dm:${anna.id}`)
      check(`${lang}: written after the app was closed and the line came back`, await until(async () => await got() > before, 40_000))
      await wait(3000)
      check(`${lang}: once`, await got() === before + 1)
    }
    if (wanted('refused')) {
      const before = await got()
      await open(lang, `send:refused:${anna.id}`)
      await wait(12_000)
      await photo('refused', lang)
      check(`${lang}: nothing leaves without a word on the refused file`, await got() === before)
      await open(lang, `dm:${anna.id}`)
      await wait(6000)
      await photo('refused-app-opened-again', lang)
    }
  }
} finally {
  if (id) await sim(`shutdown ${id}`).catch(() => {})
  await on(`rm -rf /tmp/rooftop-photos-${desk}`).catch(() => {})
  tunnel?.kill()
  relay?.kill()
  await r.close()
  await clamd.stop()
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall good')
process.exit(failures.length ? 1 : 0)
