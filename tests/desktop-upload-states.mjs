// A message with files, from the tap to the server (docs/sending.md), on the desktop app against a real server whose
// antivirus stops and comes back, and whose network is slowed then cut. In French then in English, each state photographed.
//   npm run build:web && npm run build:server && cargo build --manifest-path clients/desktop/Cargo.toml -p rooftop-native
//   node tests/desktop-upload-states.mjs [--only=fr|en] [--out=folder]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { fakeClamd } from './clamd-fake.mjs'
import { startDesktop } from './desktop.mjs'
import { until, wait } from './harness.mjs'

const freePort = () => new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const root = new URL('..', import.meta.url).pathname
const flag = (name) => process.argv.find((one) => one.startsWith(`--${name}=`))?.split('=')[1]
const out = flag('out') ?? join(root, 'dist', 'shots', 'upload-states')
const files = mkdtempSync(join(tmpdir(), 'rooftop-files-'))
mkdirSync(out, { recursive: true })
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const picture = async (name, hue, width = 1200, height = 800) => {
  const noise = await sharp({ create: { width, height, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 18 } } }).png().toBuffer()
  const scene = Buffer.from(`<svg width="${width}" height="${height}" viewBox="0 0 1200 800"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="hsl(${hue},60%,30%)"/><stop offset=".6" stop-color="hsl(${hue + 40},75%,62%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="816" cy="336" r="90" fill="#ffe9b8"/><path d="M0 800 V560 L260 380 L470 560 L700 330 L980 590 L1200 450 V800 Z" fill="hsl(${hue},45%,16%)"/></svg>`)
  const path = join(files, name)
  writeFileSync(path, await sharp(scene).composite([{ input: noise, blend: 'soft-light' }]).jpeg({ quality: 95 }).toBuffer())
  return path
}
const note = (name, said) => { const path = join(files, name); writeFileSync(path, said); return path }
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')

/** The network between the app and the server: `slow` is in bytes a second going up, `cut` drops every line and refuses new ones. */
async function network() {
  const net = { slow: 0, cut: false, to: 0, port: await freePort() }
  const lines = new Set()
  createServer((from) => {
    if (net.cut) { from.destroy(); return }
    const up = connect(net.to, '127.0.0.1')
    for (const one of [from, up]) { lines.add(one); one.on('error', () => {}); one.on('close', () => { lines.delete(one); from.destroy(); up.destroy() }) }
    up.pipe(from)
    from.on('data', async (chunk) => {
      if (net.slow) { from.pause(); await wait(chunk.length / net.slow * 1000); from.resume() }
      up.write(chunk)
    })
  }).listen(net.port, '127.0.0.1')
  net.off = () => { net.cut = true; for (const one of lines) one.destroy() }
  net.on = () => { net.cut = false }
  return net
}

const words = {
  fr: { sending: 'Envoi…', ours: 'Souci de notre côté, ça partira tout seul', offline: 'En attente de connexion', failed: 'Pas envoyé', retry: 'Réessayer', refused: 'Ce fichier contient un virus', remove: 'Retirer' },
  en: { sending: 'Sending…', ours: 'Problem on our side, it will send by itself', offline: 'Waiting for connection', failed: 'Not sent', retry: 'Retry', refused: 'This file contains a virus', remove: 'Remove' },
}

async function story(lang) {
  const t = words[lang]
  const [clamd, net] = [await fakeClamd(), await network()]
  const port = await freePort()
  net.to = port
  const r = await startDesktop({
    port,
    front: `http://new.localhost:${net.port}`,
    serverEnv: { ROOFTOP_CLAMD: clamd.address, ZENHOOK_URL: '', ZENHOOK_ERRORS_URL: '' },
    desktopEnv: { ROOFTOP_HUB: `http://127.0.0.1:${net.port}` },
    desktopArgs: ['--lang', lang],
  })
  const { desk } = r
  // The window alone, without the bare screen around it.
  const shot = async (name) => { await wait(400); const whole = join(files, 'whole.png'); desk.shot(whole); await sharp(whole).trim({ background: '#000', threshold: 4 }).toFile(join(out, `desktop-${name}-${lang}.png`)) }
  const pending = async () => (await desk.nodes()).filter((n) => n.element.startsWith('pending-line-'))
  const line = async () => (await pending()).at(-1)?.label ?? ''
  const says = (what, ms) => until(async () => (await line()).includes(what), ms)
  const gone = (ms = 20_000) => until(async () => (await pending()).length === 0, ms)
  const send = async (paths, say) => {
    await desk.click({ id: 'room-chat-input' })
    // Enter comes while the picture is still being read: it leaves with its words all the same.
    for (const path of paths) { await desk.type(path); await desk.key('ctrl+a'); await desk.key('ctrl+x'); await wait(200); await desk.key('ctrl+v'); await wait(300) }
    await desk.type(say); await wait(200)
    await desk.key('Return')
  }
  try {
    await desk.signIn(lang === 'fr' ? 'Anouk' : 'Alice')
    await desk.click({ id: 'flc-skip' }, 3000).catch(() => {})
    await desk.click({ id: 'rail-space-hub' })
    const lobby = await desk.until((s) => s.channels.find((c) => c.kind === 'text' && c.name === 'Lobby'))
    await desk.click({ id: `room-row-${lobby.id}` })

    net.slow = 700_000
    await send([await picture('roof.jpg', 200, 4200, 2800)], lang === 'fr' ? 'la vue depuis le toit' : 'the view from the roof')
    check(`${lang}: on screen at once, sending with its percentage`, !!(await until(async () => new RegExp(`${t.sending} [1-9]\\d %`).test(await line()), 20_000)), await line())
    await shot('sending')
    net.slow = 0
    check(`${lang}: it arrives`, !!(await gone()))

    await clamd.stop()
    await send([await picture('night.jpg', 250), note('plan.txt', `plan ${lang}`)], lang === 'fr' ? 'et de nuit' : 'and at night')
    await wait(6000)
    check(`${lang}: nothing is said of the first tries`, (await line()).includes(t.sending), await line())
    check(`${lang}: past 10 s, ours`, !!(await says(t.ours, 15_000)), await line())
    await shot('retrying')
    const after = lang === 'fr' ? 'tu me diras' : 'tell me what you think'
    await desk.click({ id: 'room-chat-input' }); await desk.type(after); await desk.key('Return')
    check(`${lang}: a text written after it is not held`, !!(await until(async () => { const left = await pending(); return left.length === 1 && !left[0].label.includes(after) && (await desk.nodes()).some((n) => n.label.includes(after)) }, 5000)))
    await clamd.start()
    check(`${lang}: the antivirus back, it leaves by itself`, !!(await gone(45_000)))
    await wait(1200)
    await shot('sent-after-recovery')

    await clamd.stop()
    await send([await picture('bbq.jpg', 20)], lang === 'fr' ? 'le barbecue' : 'the barbecue')
    check(`${lang}: past 60 s, not sent`, !!(await says(t.failed, 75_000)), await line())
    await shot('failed')
    await clamd.start()
    await desk.click((n) => n.element.startsWith('pending-file-') && n.label === `bbq.jpg, ${t.failed}, ${t.retry}`)
    check(`${lang}: a tap on the picture sends it`, !!(await gone(8000)))

    net.off()
    await send([await picture('train.jpg', 140)], lang === 'fr' ? 'dans le train' : 'on the train')
    check(`${lang}: offline is said, never a failure`, !!(await says(t.offline, 15_000)), await line())
    await shot('offline')
    net.on()
    check(`${lang}: back online, it leaves by itself`, !!(await gone(60_000)))

    await send([await picture('sunset.jpg', 330), note('setup.txt', EICAR)], lang === 'fr' ? 'les deux fichiers' : 'both files')
    check(`${lang}: the file says why it is refused`, !!(await says(t.refused, 15_000)), await line())
    await shot('refused')
    await desk.click((n) => n.element.startsWith('pending-remove-') && n.label === t.remove)
    check(`${lang}: taken off, the rest leaves`, !!(await gone(15_000)))
  } catch (error) {
    check(`${lang}: the story goes to its end`, false, String(error?.stack ?? error))
    desk.shot(join(files, `stopped-${lang}.png`))
    console.log(join(files, `stopped-${lang}.png`))
  } finally {
    await r.close()
    await clamd.stop()
  }
}
for (const lang of ['fr', 'en']) if (!flag('only') || flag('only') === lang) await story(lang)
console.log(failures.length ? `${failures.length} failed` : 'all good')
process.exit(failures.length ? 1 : 0)
