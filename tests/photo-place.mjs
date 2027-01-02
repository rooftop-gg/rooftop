// What a photo keeps to itself when it is sent in an encrypted conversation: the place it was taken at, the phone, the
// date. The server cannot clean what it cannot read, so the page does it before sealing (clients/web/runtime/pictures.ts,
// shared/image-meta.ts), by what the file is and not by what its name says: a browser takes a file's type from its name.
// Chromium without GPU, nothing real reached: every picture is drawn here, its place is made up.
// Build first: node tools/build-web.mjs web && bun tools/build-server.ts
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }

const r = await startRooftop({ serverEnv: { ROOFTOP_REBOOT_COUNTDOWN_SEC: '0' } })
try {
  const ben = await r.person('Ben', { width: 1100, height: 800 })
  const ada = await r.person('Ada', { width: 1440, height: 900 }, { context: (one) => one.addInitScript(() => {
    const Line = window.WebSocket
    window.lines = new Set()
    window.cut = false
    window.WebSocket = class extends Line {
      constructor(url, ...rest) { super(window.cut ? 'ws://127.0.0.1:9' : url, ...rest); window.lines.add(this) }
    }
  }) })
  await r.befriend(ben, ada)
  const { page } = ada
  const talk = async (one, name) => { await one.page.click('#spacerail .sr-dm'); await one.page.locator('#contactbook .cb-friend-go', { hasText: name }).first().click(); await one.page.waitForSelector('#sayinput', { state: 'visible' }) }
  await talk(ada, 'Ben')
  await talk(ben, 'Ada')
  await page.evaluate((id) => window.__rooftop.home.setDmE2ee(id, true), ben.id)
  check('the conversation is encrypted', !!(await until(() => ben.page.evaluate((id) => window.__rooftop.home.isDmE2eeEnabled(id), ada.id), 15_000)))

  /** Puts a picture in the bar: what it really is, what its name says, the place written in it, and where in the file. */
  const put = (one) => page.evaluate(async ({ real, name, said, width, height, place, turned, where }) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const pen = canvas.getContext('2d')
    const dots = pen.createImageData(width, height)
    for (let i = 0; i < dots.data.length; i += 1) dots.data[i] = i % 4 === 3 ? 255 : Math.random() * 255
    pen.putImageData(dots, 0, 0)
    const drawn = await new Promise((done) => canvas.toBlob(done, real, 0.9))
    if (drawn.type !== real) return null
    const plain = new Uint8Array(await drawn.arrayBuffer())
    const letters = new TextEncoder().encode(place)
    let parts
    if (real === 'image/jpeg') {
      // An Exif block as a phone writes it: which way up, then the words.
      const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turned ? 6 : 1, 0, 0, 0x01, 0x0e, 0, 2, 0, 0, 0, letters.length, 0, 0, 0, 38, 0, 0, 0, 0]
      const size = 2 + 6 + tiff.length + letters.length
      const block = new Uint8Array([0xff, 0xe1, size >> 8, size & 255, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, ...letters])
      // The first block, JFIF, as every browser draws it.
      const first = 4 + plain[4] * 256 + plain[5]
      const lost = new Uint8Array([0, 1, 2])
      parts = where === 'stray' ? [plain.subarray(0, first), lost, block, lost, plain.subarray(first)]
        : where === 'after the pixels' ? [plain.subarray(0, -2), block, plain.subarray(-2)]
          : where === 'behind' ? [plain, plain.subarray(0, 2), block, plain.subarray(2)]
            : [plain.subarray(0, 2), block, plain.subarray(2)]
    } else if (real === 'image/png') {
      const text = new Uint8Array([...new TextEncoder().encode('Comment\0'), ...letters])
      const chunk = new Uint8Array(12 + text.length)
      chunk.set([0, 0, text.length >> 8, text.length & 255, 0x74, 0x45, 0x58, 0x74])
      chunk.set(text, 8)
      let crc = -1
      for (const byte of chunk.subarray(4, 8 + text.length)) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0) }
      new DataView(chunk.buffer).setInt32(8 + text.length, ~crc)
      parts = where === 'behind' ? [plain, chunk] : [plain.subarray(0, 33), chunk, plain.subarray(33)]
    } else {
      const odd = letters.length & 1
      const chunk = new Uint8Array(8 + letters.length + odd)
      chunk.set([0x45, 0x58, 0x49, 0x46, letters.length])
      chunk.set(letters, 8)
      const whole = new Uint8Array([...plain, ...chunk])
      new DataView(whole.buffer).setUint32(4, whole.length - 8, true)
      parts = [whole]
    }
    // In one piece, like a file from a disk: Firefox does not open a JPEG whose first piece is its first two bytes.
    const file = new File([await new Blob(parts).arrayBuffer()], name, { type: said })
    const held = new TextDecoder('latin1').decode(await file.arrayBuffer()).includes(place)
    const data = new DataTransfer()
    data.items.add(file)
    document.querySelector('#sayinput').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
    return held && file.size
  }, one)
  const send = async (one) => {
    const size = await put(one)
    if (size === null) return null
    await page.waitForSelector('#tray .tile')
    if (one.hd) await page.click('#tray [data-toggle-hd-all]')
    await page.focus('#sayinput')
    await page.keyboard.press('Enter')
    return size
  }
  /** The pictures Ben can open, once there are `many`: their bytes as he would save them, read as letters. */
  const opened = async (many) => {
    // Counted and read in one look: between two, the page may be drawing its lines again.
    const read = (least) => ben.page.evaluate(async (wanted) => {
      const shown = [...document.querySelectorAll('#lines img')].filter((one) => one.src.startsWith('blob:') && one.naturalWidth > 100)
        .map((one) => ({ width: one.naturalWidth, height: one.naturalHeight, bytes: fetch(one.src).then((got) => got.arrayBuffer()) }))
      if (shown.length < wanted) return null
      return Promise.all(shown.map(async ({ bytes, ...size }) => { const all = await bytes; return { letters: new TextDecoder('latin1').decode(all), size: all.byteLength, ...size } }))
    }, least)
    let found = null
    await until(async () => (found = await read(many)), 30_000)
    return found ?? read(0)
  }
  const small = { width: 400, height: 300 }
  const sent = [
    { what: 'a photo whose name tells the truth', real: 'image/jpeg', name: 'vrai.jpg', said: 'image/jpeg', place: 'PLACE-TRUE-48.85N', ...small },
    { what: 'a photo named .png', real: 'image/jpeg', name: 'photo.png', said: 'image/png', place: 'PLACE-PNG-48.85N', ...small, turned: true },
    { what: 'a photo named .webp', real: 'image/jpeg', name: 'photo.webp', said: 'image/webp', place: 'PLACE-WEBP-48.85N', ...small },
    { what: 'a PNG named .jpg', real: 'image/png', name: 'capture.jpg', said: 'image/jpeg', place: 'PLACE-JPG-48.85N', ...small },
    { what: 'a WebP named .png', real: 'image/webp', name: 'image.png', said: 'image/png', place: 'PLACE-RIFF-48.85N', ...small },
    { what: 'a photo with stray bytes between its blocks', real: 'image/jpeg', name: 'perdus.jpg', said: 'image/jpeg', place: 'PLACE-STRAY-48.85N', ...small, where: 'stray', turned: true },
    { what: 'a photo with a block after its pixels', real: 'image/jpeg', name: 'apres.jpg', said: 'image/jpeg', place: 'PLACE-AFTER-48.85N', ...small, where: 'after the pixels' },
    { what: 'a photo with a second one behind it', real: 'image/jpeg', name: 'double.jpg', said: 'image/jpeg', place: 'PLACE-SECOND-48.85N', ...small, where: 'behind' },
    { what: 'a PNG with words after its end', real: 'image/png', name: 'fin.png', said: 'image/png', place: 'PLACE-END-48.85N', ...small, where: 'behind' },
    { what: 'a photo named .png, in HD', real: 'image/jpeg', name: 'grande.png', said: 'image/png', place: 'PLACE-HD-48.85N', width: 1600, height: 1200, hd: true },
  ]
  let many = 0
  for (const one of sent) {
    const size = await send(one)
    if (size === null) { console.log(`--   ${one.what}: this browser draws no ${one.real}`); continue }
    many += 1
    const all = await opened(many)
    const got = all.at(-1)
    check(`${one.what}: it arrives, whole`, size > 0 && all.length === many && got.width === (one.turned ? one.height : one.width), JSON.stringify(all.map(({ letters, ...rest }) => rest)))
    if (one.hd) check(`${one.what}: as heavy as it left`, got?.size > size * 0.95, `${got?.size} of ${size}`)
    check(`${one.what}: its place stays here`, !!got && !got.letters.includes(one.place))
  }

  // ---- bad timing: sent during a cut, and the page opened again before it could leave
  await page.evaluate(() => { window.cut = true; for (const one of window.lines) one.close() })
  await until(() => page.evaluate(() => !window.__rooftop.home.connected), 5000)
  const late = { real: 'image/jpeg', name: 'coupure.png', said: 'image/png', place: 'PLACE-CUT-48.85N', width: 420, height: 300 }
  await send(late)
  await until(() => page.locator('#lines > p.pending').count(), 5000)
  await wait(1200)
  await page.goto(`${r.accounts.url}/app/?e2e=1`)
  const all = await opened(many + 1)
  check('sent during a cut, then opened again: it arrives once', all.filter((one) => one.width === late.width).length === 1, JSON.stringify(all.map(({ letters, ...rest }) => rest)))
  check('sent during a cut, then opened again: its place stays here', all.length > many && !all.some((one) => one.letters.includes(late.place)))
  // WebKit and Firefox tell of the dead end the lines were sent to during the cut.
  const wrong = (one) => one.errors.filter((said) => !/port 9 blocked|ws:\/\/127\.0\.0\.1:9\//i.test(said))
  for (const one of r.people) check(`${one.name}: no page error`, !wrong(one).length, wrong(one).join(' | '))
} finally {
  await r.close()
}
if (failures.length) { console.log(`\n${failures.length} failed: ${failures.join(', ')}`); process.exit(1) }
console.log('\nall good')
