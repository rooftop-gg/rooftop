// A big file sent during a cut, kept on the device until it leaves (docs/sending.md): it goes to the disk and comes back a
// piece at a time (clients/web/runtime/send-store.ts), whole or not at all. Taken back, or the page closed, or the disk
// full, halfway: nothing of it stays. Chromium without GPU, nothing real reached.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'

const MB = 1024 * 1024
const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
/** Words, so that the server takes them, never the same twice. */
const words = (size) => Buffer.from(randomBytes(Math.ceil(size * 0.75) + 3).toString('base64').slice(0, size))
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
/** Chosen from the disk, as people do: big ones handed over in memory take seconds. */
const folder = mkdtempSync(join(tmpdir(), 'rooftop-big-'))

const r = await startRooftop()
try {
  const context = (one) => one.addInitScript(() => {
    const Line = window.WebSocket
    window.lines = new Set()
    // Through a page opened again too: what waits must not leave before we have looked.
    window.cut = sessionStorage.getItem('cut') === '1'
    window.WebSocket = class extends Line {
      constructor(url, ...rest) { super(window.cut ? 'ws://127.0.0.1:9' : url, ...rest); window.lines.add(this) }
    }
    /** The biggest piece of a file read, sealed or opened at once. */
    window.biggest = 0
    /** How long each piece takes to seal, and after how many pieces the disk is full. */
    window.slow = 0
    window.room = Infinity
    window.written = 0
    const note = (size) => { window.biggest = Math.max(window.biggest, size) }
    const read = Blob.prototype.arrayBuffer
    if (window.top === window) Blob.prototype.arrayBuffer = function () { note(this.size); return read.call(this) }
    for (const name of ['encrypt', 'decrypt']) {
      const was = SubtleCrypto.prototype[name]
      SubtleCrypto.prototype[name] = async function (how, key, bytes) {
        note(bytes.byteLength)
        if (window.slow && bytes.byteLength > 100_000) await new Promise((done) => setTimeout(done, window.slow))
        return was.call(this, how, key, bytes)
      }
    }
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...all) {
      if (this.name === 'files' && ++window.written > window.room) throw new DOMException('full', 'QuotaExceededError')
      return put.apply(this, all)
    }
    // What really leaves, by size.
    window.left = []
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof Blob) window.left.push(read.call(body).then(async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((one) => one.toString(16).padStart(2, '0')).join('')))
      return send.call(this, body)
    }
  })
  const ben = await r.person('Ben')
  const ada = await r.person('Ada', { width: 1180, height: 760 }, { context })
  const { page } = ada
  page.setDefaultTimeout(10_000)
  await r.openChat(ben)
  await r.openChat(ada)
  const cut = async () => { await page.evaluate(() => { sessionStorage.setItem('cut', '1'); window.cut = true; for (const one of window.lines) one.close() }); await until(() => page.evaluate(() => window.__rooftop.net.status !== 'online'), 5000) }
  const back = async () => {
    await page.evaluate(() => { sessionStorage.removeItem('cut'); window.cut = false; dispatchEvent(new Event('online')) })
    await until(() => page.evaluate(() => window.__rooftop.net.status === 'online'), 30_000)
  }
  const pending = '#lines > p.pending'
  const sendOn = async (files, say) => {
    await page.click('#say .say-plus')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#menu [data-plus="file"]')])
    await chooser.setFiles(files.map(([name, bytes]) => { const path = join(folder, name); writeFileSync(path, bytes); return path }))
    await page.waitForSelector('#tray .tile')
    await page.fill('#sayinput', say)
    await page.keyboard.press('Enter')
    await page.waitForSelector(pending)
  }
  /** What the page keeps on the device. */
  const disk = (words = '') => page.evaluate(async (said) => {
    if (!(await indexedDB.databases()).some((one) => one.name === 'rooftop-sending-v1')) return { messages: 0, files: [], clear: false }
    const db = await new Promise((done, fail) => { const q = indexedDB.open('rooftop-sending-v1'); q.onsuccess = () => done(q.result); q.onerror = () => fail(q.error) })
    const ask = (store, how) => new Promise((done) => { const q = db.transaction(store).objectStore(store)[how](); q.onsuccess = () => done(q.result) })
    const [messages, files] = [await ask('messages', 'getAll'), await ask('files', 'getAllKeys')]
    const rows = said ? await ask('files', 'getAll') : []
    db.close()
    return { messages: messages.length, files, clear: [...messages, ...rows].some((one) => said && new TextDecoder('latin1').decode(one.data).includes(said)) }
  }, words)
  const nothingLeft = () => until(async () => { const now = await disk(); return !now.messages && !now.files.length }, 8000)
  const times = (say) => ben.page.locator('#lines > p[data-message]', { hasText: say }).count()
  const arrives = async (say) => { await until(async () => (await times(say)) > 0, 20_000); await wait(700); return (await times(say)) === 1 }
  const open = async () => {
    await page.goto(`${r.accounts.url}/app/?e2e=1`)
    await until(() => page.evaluate(() => window.__rooftop?.net.status === 'online' && !!window.__rooftop.home.me))
    if (!(await until(() => page.isVisible('#sayinput'), 1500))) { await page.click('#spacerail [data-space-slug="hub"]'); await r.openChat(ada) }
  }
  const hashes = () => page.evaluate(() => Promise.all(window.left))
  /** These bytes left, all of them: in parts of 8 MB from 16 MB up, as the server asks. */
  const went = async (...files) => {
    const sent = await hashes()
    return files.every((file) => {
      const size = file.length >= 16 * MB ? 8 * MB : file.length
      return Array.from({ length: Math.ceil(file.length / size) }, (_, at) => sha(file.subarray(at * size, (at + 1) * size))).every((one) => sent.includes(one))
    })
  }

  // ---- kept a piece at a time, whole, sealed
  const MARK = 'WORDS IN CLEAR IN THE FILE '
  const big = Buffer.concat([words(20 * MB + 123), Buffer.from(MARK.repeat(50))])
  const small = Buffer.from(`${MARK} small`)
  const exact = words(16 * MB)
  await cut()
  await page.evaluate(() => { window.biggest = 0 })
  await sendOn([['big.txt', big], ['small.txt', small], ['exact.txt', exact]], 'three files')
  check('a message with big files is kept', !!(await until(async () => (await disk()).messages === 1, 15_000)))
  const most = await page.evaluate(() => window.biggest)
  check('never more than 8 MB of it at once', most > 0 && most <= 8 * MB + 64, `${(most / MB).toFixed(1)} MB`)
  const kept = await disk(MARK)
  check('nothing of it in clear on the disk', !kept.clear && kept.files.length > 0)
  await page.evaluate(() => sessionStorage.removeItem('cut'))
  await open()
  check('opened again: it reaches the others, once', await arrives('three files'))
  check('the same files, to the last byte', await went(big, small, exact), JSON.stringify(await hashes()))
  const reread = await page.evaluate(() => window.biggest)
  check('read back 8 MB at most at once', reread > 0 && reread <= 8 * MB + 64, `${(reread / MB).toFixed(1)} MB`)
  check('written there: nothing of it stays on the device', !!(await nothingLeft()))

  // ---- bad timing: taken back while it is still being written
  await cut()
  await page.evaluate(() => { window.slow = 700 })
  await sendOn([['back.txt', words(30 * MB)]], '')
  const begun = await until(async () => { const now = await disk(); return now.files.length > 0 && !now.messages }, 5000)
  check('no message before all of its files are there', !!begun)
  await page.locator(`${pending} [data-drop-file], ${pending} [data-drop-send]`).first().evaluate((one) => one.click())
  check('taken back halfway: the line is gone', !!(await until(async () => !(await page.$(pending)), 3000)))
  await wait(3500)
  const after = await disk()
  check('and nothing of it is on the device', !after.messages && !after.files.length, JSON.stringify(after))

  // ---- bad timing: the page closed while it is still being written
  await sendOn([['closed.txt', words(30 * MB)]], 'closed halfway')
  await until(async () => (await disk()).files.length > 0, 5000)
  await page.evaluate(() => sessionStorage.removeItem('cut'))
  await open()
  check('closed halfway: the pieces are swept', !!(await nothingLeft()), JSON.stringify(await disk()))
  check('and a piece of a file never leaves', !(await times('closed halfway')) && !(await hashes()).length)

  // ---- another tab opens while this one writes: it sweeps nothing
  await cut()
  await page.evaluate(() => { window.slow = 1200 })
  const shared = words(30 * MB)
  await sendOn([['shared.txt', shared]], 'two tabs')
  await until(async () => (await disk()).files.length > 0, 5000)
  const tab = await ada.context.newPage()
  await tab.goto(`${r.accounts.url}/app/?e2e=1`)
  await until(() => tab.evaluate(() => window.__rooftop?.net.status === 'online' && !!window.__rooftop.home.me))
  check('a tab opened meanwhile leaves it alone', !!(await until(async () => { const now = await disk(); return now.messages === 1 && now.files.length === 4 }, 9000)), JSON.stringify(await disk()))
  await tab.close()
  await back()
  check('and it leaves once', await arrives('two tabs') && await went(shared))
  await nothingLeft()

  // ---- a rare case: the disk full halfway
  await cut()
  await page.evaluate(() => { window.slow = 0; window.written = 0; window.room = 2; window.left.length = 0 })
  const full = words(30 * MB)
  await sendOn([['full.txt', full]], 'disk full')
  await until(() => page.evaluate(() => window.written > 2), 5000)
  check('the disk full halfway: the pieces give their room back', !!(await nothingLeft()), JSON.stringify(await disk()))
  await page.evaluate(() => { window.room = Infinity })
  await back()
  check('and it leaves all the same, from memory', await arrives('disk full') && await went(full))

  // ---- a rare case: kept by the version before, each file in one
  await cut()
  const old = words(9 * MB)
  await sendOn([['old.txt', old]], 'kept before')
  await until(async () => (await disk()).messages === 1, 8000)
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (one) => one.charCodeAt(0))
    const db = await new Promise((done) => { const q = indexedDB.open('rooftop-sending-v1'); q.onsuccess = () => done(q.result) })
    const ask = (q) => new Promise((done, fail) => { q.onsuccess = () => done(q.result); q.onerror = () => fail(q.error) })
    const key = await ask(db.transaction('keys').objectStore('keys').get('key'))
    const [[nonce]] = await ask(db.transaction('files').objectStore('files').getAllKeys())
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)
    const store = db.transaction('files', 'readwrite').objectStore('files')
    store.clear()
    await ask(store.put({ iv, data }, [nonce, 0]))
    db.close()
  }, old.toString('base64'))
  await page.evaluate(() => sessionStorage.removeItem('cut'))
  await open()
  check('kept by the version before: it still leaves, whole', await arrives('kept before') && await went(old))
  check('and nothing of it stays', !!(await nothingLeft()))

  // ---- bad timing: signed out while it is still being written
  await cut()
  await page.evaluate(() => { window.slow = 700 })
  await sendOn([['secret.txt', words(30 * MB)]], 'signed out halfway')
  await until(async () => (await disk()).files.length > 0, 5000)
  await page.locator('[aria-label="Réglages"]:visible').first().click()
  const leave = page.locator('#settings .settings-logout').first()
  await leave.evaluate((one) => one.click())
  await leave.evaluate((one) => one.click())
  await until(() => page.evaluate(() => !window.__rooftop?.home.me), 15_000)
  await wait(1500)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  await page.waitForSelector('#door input')
  const out = await disk()
  check('signed out halfway: nothing of it is on the device', !out.messages && !out.files.length, JSON.stringify(out))
  check('not even its key', !(await page.evaluate(async () => (await indexedDB.databases()).some((one) => one.name === 'rooftop-sending-v1'))))

  // The address that answers nobody, as Firefox and WebKit say it.
  const real = (one) => one.errors.filter((said) => !/127\.0\.0\.1:9\b|port 9 blocked/.test(said))
  for (const one of r.people) check(`${one.name}: no page error`, !real(one).length, real(one).join(' | '))
} finally {
  await r.close()
  rmSync(folder, { recursive: true, force: true })
}
if (failures.length) { console.log(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
