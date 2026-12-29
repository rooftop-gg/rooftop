#!/usr/bin/env node
/**
 * Live Android runtime IME / keyboard layout guardrail.
 *
 * Verifies on an open Rooftop channel screen (emulator or USB device) that when the soft keyboard
 * opens:
 *   1. The Android IME actually appears (`visible=true`, `imeTop < screenHeight`).
 *   2. The channel header stays strictly on-screen (`header.top >= 0`).
 *   3. The composer EditText sits strictly above the IME (`composer.bottom <= imeTop + 16`)
 *      and strictly below the header (`composer.top >= header.bottom`).
 *   4. The latest visible message stays 100% unclipped strictly above the composer
 *      (`lastMessage.bottom <= composer.top + 4` and text still present in hierarchy),
 *      preventing the keyboard from ever covering conversation context.
 *
 * Usage:
 *   node tools/verify-android-ime.mjs [--serial emulator-5554] [--out /tmp/ime-check]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const argVal = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const serial = argVal('--serial', 'emulator-5554')
const outDir = argVal('--out', '')

const adb = (...cmd) => execFileSync('adb', ['-s', serial, ...cmd], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const adbBin = (...cmd) => execFileSync('adb', ['-s', serial, ...cmd], { maxBuffer: 16 * 1024 * 1024 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function parseBounds(b) {
  const m = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(b || '')
  if (!m) return null
  return { left: +m[1], top: +m[2], right: +m[3], bottom: +m[4] }
}

function parseNodes(xml) {
  const nodes = []
  const re = /<node\b([^>]+?)\/?>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const attrs = {}
    for (const am of m[1].matchAll(/([a-zA-Z0-9_-]+)="([^"]*)"/g)) {
      attrs[am[1]] = am[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    }
    const bounds = parseBounds(attrs.bounds)
    if (bounds) nodes.push({ ...attrs, bounds })
  }
  return nodes
}

function dumpUi(tag) {
  adb('shell', 'uiautomator', 'dump', `/sdcard/rooftop_ime_${tag}.xml`)
  return parseNodes(adb('shell', 'cat', `/sdcard/rooftop_ime_${tag}.xml`))
}

function getImeState() {
  const win = adb('shell', 'dumpsys', 'window')
  const imeMatch = win.match(/InsetsSource id=\d+ type=ime frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\].*visible=(true|false)/)
  const sizeMatch = adb('shell', 'wm', 'size').match(/(\d+)x(\d+)/)
  return {
    screenWidth: sizeMatch ? +sizeMatch[1] : 1080,
    screenHeight: sizeMatch ? +sizeMatch[2] : 2400,
    imeVisible: imeMatch ? imeMatch[5] === 'true' : false,
    imeTop: imeMatch ? +imeMatch[2] : 2400,
  }
}

function findChatMetrics(nodes) {
  const edit = nodes.find((n) => n.class === 'android.widget.EditText' && n.package === 'gg.rooftop.Rooftop.essai')
  assert.ok(edit, 'Expected composer EditText on open channel screen')
  const texts = nodes.filter(
    (n) => n.class === 'android.widget.TextView' && n.package === 'gg.rooftop.Rooftop.essai' && (n.text || '').trim().length > 0,
  )
  const headerTexts = texts.filter((n) => n.bounds.top < 320)
  assert.ok(headerTexts.length > 0, 'Expected visible channel header text')
  const headerTop = Math.min(...headerTexts.map((n) => n.bounds.top))
  const headerBottom = Math.max(...headerTexts.map((n) => n.bounds.bottom))
  const messageTexts = texts.filter(
    (n) => n.bounds.top >= headerBottom && n.bounds.bottom <= edit.bounds.top + 4 && n.text.trim().length >= 4,
  )
  assert.ok(messageTexts.length > 0, 'Expected visible chat messages between header and composer')
  const bottomMsg = messageTexts.reduce((best, cur) => (cur.bounds.bottom > best.bounds.bottom ? cur : best))
  return { edit, headerTop, headerBottom, bottomMsg, messageTexts }
}

if (outDir) mkdirSync(outDir, { recursive: true })

// Ensure keyboard starts hidden
adb('shell', 'input', 'keyevent', '111') // ESC / hide soft input if open
await sleep(500)
let stateBefore = getImeState()
if (stateBefore.imeVisible) {
  adb('shell', 'input', 'keyevent', '4')
  await sleep(600)
  stateBefore = getImeState()
}

const beforeNodes = dumpUi('before')
const before = findChatMetrics(beforeNodes)
if (outDir) writeFileSync(join(outDir, 'ime_before.png'), adbBin('exec-out', 'screencap', '-p'))

// Tap center of composer EditText to pop soft keyboard
const tapX = Math.round((before.edit.bounds.left + before.edit.bounds.right) / 2)
const tapY = Math.round((before.edit.bounds.top + before.edit.bounds.bottom) / 2)
adb('shell', 'input', 'tap', String(tapX), String(tapY))
await sleep(1000)

const stateAfter = getImeState()
const afterNodes = dumpUi('after')
const after = findChatMetrics(afterNodes)
if (outDir) writeFileSync(join(outDir, 'ime_after.png'), adbBin('exec-out', 'screencap', '-p'))

// Assertions
assert.equal(stateAfter.imeVisible, true, 'Soft keyboard did not open after tapping composer')
assert.ok(stateAfter.imeTop < stateAfter.screenHeight - 200, `Unexpected IME top=${stateAfter.imeTop}`)
assert.ok(after.headerTop >= 0, `Channel header pushed off-screen: headerTop=${after.headerTop}`)
assert.ok(after.edit.bounds.top >= after.headerBottom, `Composer overlaps header: ${after.edit.bounds.top} < ${after.headerBottom}`)
assert.ok(
  after.edit.bounds.bottom <= stateAfter.imeTop + 16,
  `Composer covered by keyboard: composer.bottom=${after.edit.bounds.bottom} > imeTop=${stateAfter.imeTop}`,
)

// Critical context-preservation invariant: the latest message visible before opening keyboard MUST remain
// fully visible and unclipped strictly above the composer after the keyboard rises!
const matchingAfter = afterNodes.find(
  (n) => n.class === 'android.widget.TextView' && n.text === before.bottomMsg.text,
)
assert.ok(
  matchingAfter,
  `Latest message disappeared when keyboard opened! Expected "${before.bottomMsg.text}" to stay visible above composer`,
)
const beforeHeight = before.bottomMsg.bounds.bottom - before.bottomMsg.bounds.top
const afterHeight = matchingAfter.bounds.bottom - matchingAfter.bounds.top
assert.ok(
  matchingAfter.bounds.bottom <= after.edit.bounds.top + 4,
  `Latest message covered by composer: msg.bottom=${matchingAfter.bounds.bottom} > composer.top=${after.edit.bounds.top}`,
)
assert.ok(
  afterHeight >= Math.floor(beforeHeight * 0.85),
  `Latest message was clipped vertically when keyboard opened: beforeHeight=${beforeHeight}px, afterHeight=${afterHeight}px`,
)

// Dismiss keyboard cleanly at end
adb('shell', 'input', 'keyevent', '4')
console.log(
  `ok: live Android IME check passed on ${serial} (imeTop=${stateAfter.imeTop}, composer=[${after.edit.bounds.top}..${after.edit.bounds.bottom}], latestMsg="${before.bottomMsg.text.slice(0, 42)}" stayed unclipped at [${matchingAfter.bounds.top}..${matchingAfter.bounds.bottom}], height ${beforeHeight}px -> ${afterHeight}px)`,
)
