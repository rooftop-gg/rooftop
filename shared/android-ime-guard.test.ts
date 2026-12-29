import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const ANDROID_MAIN = join(ROOT, 'clients/android/app/src/main')

function extractBraceBlock(src: string, openIdx: number): string {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (esc) { esc = false; continue }
      if (ch === '\\') { esc = true; continue }
      if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
  }
  return ''
}

describe('Android keyboard & IME layout guardrail', () => {
  test('AndroidManifest uses adjustResize and MainActivity avoids SideEffect edge-to-edge thrashing', () => {
    const manifest = readFileSync(join(ANDROID_MAIN, 'AndroidManifest.xml'), 'utf8')
    expect(manifest).toContain('android:windowSoftInputMode="adjustResize"')
    expect(manifest).not.toMatch(/android:windowSoftInputMode="adjust(?:Pan|Nothing)"/)

    const mainActivity = readFileSync(join(ANDROID_MAIN, 'java/gg/rooftop/Rooftop/MainActivity.kt'), 'utf8')
    expect(mainActivity).toContain('enableEdgeToEdge(')
    expect(mainActivity).not.toMatch(/SideEffect\s*\{[\s\S]*?enableEdgeToEdge\s*\(/)
  })

  test('ChatScreens anchors messages bottom-up with reverseLayout=true, imeNestedScroll, and unified IME insets', () => {
    const chat = readFileSync(join(ANDROID_MAIN, 'java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt'), 'utf8')
    expect(chat).toMatch(/LazyColumn\s*\([\s\S]*?reverseLayout\s*=\s*true/)
    expect(chat).toContain('messages.asReversed()')
    expect(chat).toContain('imeNestedScroll()')
    expect(chat).toContain('WindowInsets.navigationBars.union(WindowInsets.ime)')
    expect(chat).toContain('scrollToItem(0)')
    expect(chat).toContain('animateScrollToItem(0)')

    const auth = readFileSync(join(ANDROID_MAIN, 'java/gg/rooftop/Rooftop/ui/screens/AuthScreen.kt'), 'utf8')
    expect(auth).toContain('innerTextField()')
    expect(auth).toContain('InputTransformation')
    expect(auth).toContain('ContentType.SmsOtpCode')
  })

  test('every ModalBottomSheet containing a text field enforces skipPartiallyExpanded, IME insets, and flexible list height', () => {
    const uiRoot = join(ANDROID_MAIN, 'java/gg/rooftop/Rooftop/ui')
    for (const entry of readdirSync(uiRoot, { recursive: true, encoding: 'utf8' })) {
      if (!entry.endsWith('.kt')) continue
      const text = readFileSync(join(uiRoot, entry), 'utf8')
      const re = /ModalBottomSheet\s*\(/g
      let m: RegExpExecArray | null
      while ((m = re.exec(text)) !== null) {
        let pDepth = 0
        let bodyStart = -1
        for (let i = m.index + m[0].length - 1; i < text.length; i++) {
          if (text[i] === '(') pDepth++
          else if (text[i] === ')') {
            pDepth--
            if (pDepth === 0) {
              bodyStart = text.indexOf('{', i)
              break
            }
          }
        }
        if (bodyStart < 0) continue
        const callHeader = text.slice(Math.max(0, m.index - 220), bodyStart)
        const body = extractBraceBlock(text, bodyStart)
        if (!/\b(?:BasicTextField|OutlinedTextField|TextField)\s*\(/.test(body)) continue
        expect(callHeader, `${entry} input sheet missing skipPartiallyExpanded = true`).toContain('skipPartiallyExpanded = true')
        expect(
          body.includes('WindowInsets.ime') || body.includes('imePadding()'),
          `${entry} input sheet missing IME insets`,
        ).toBe(true)
        const lazyRe = /Lazy(?:Column|VerticalGrid)\s*\(/g
        let lm: RegExpExecArray | null
        while ((lm = lazyRe.exec(body)) !== null) {
          let ld = 0
          let lEnd = -1
          for (let i = lm.index + lm[0].length - 1; i < body.length; i++) {
            if (body[i] === '(') ld++
            else if (body[i] === ')') {
              ld--
              if (ld === 0) { lEnd = i + 1; break }
            }
          }
          if (lEnd < 0) continue
          const lazyArgs = body.slice(lm.index, lEnd)
          expect(lazyArgs, `${entry} input sheet hardcodes fixed Lazy list height`).not.toMatch(/\.height\s*\(\s*\d+\.dp\s*\)/)
        }
      }
    }
  })
})
