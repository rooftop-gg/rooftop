/**
 * Client-side error filter, stack locator, and secret/PII scrubber for `POST /api/report`.
 * Keeps real Rooftop errors actionable (including `file:line` for unhandled promise rejections),
 * drops browser-extension / injected / foreign-origin script noise, and strips tokens/PII before sending.
 */

const EXTENSION_OR_INJECTED_RE =
  /(?:chrome|moz|edge|safari|safari-web)-extension:\/\/|webkit-masked-url:\/\/|userscript:\/\/|moz-nullprincipal:|about:srcdoc|debugger:\/\//i

const NOISE_NAME_RE = /^(?:AbortError|NotAllowedError)$/
const NOISE_MESSAGE_RE = /ResizeObserver|Failed to fetch|NetworkError|AbortError|Load failed|Script error|NotAllowedError/
const ACTIONABLE_LOAD_RE = /dynamically imported module|importing a module script|WebAssembly|\bwasm\b/i

const URL_IN_STACK_RE = /(?:https?|capacitor):\/\/[^\s)'"`]+/gi
const FRAME_LINE_RE = /^\s*at\s+|@/m
const INJECTED_TOP_FRAME_RE = /(?:<anonymous>|VM\d+):\d+:\d+|\beval\s+at\b|>\s*(?:eval|Function)\b|\beval code\b/i
const OWN_URL_LOC_RE = /((?:https?|capacitor):\/\/[^\s)'"`]+?):(\d+)(?::(\d+))?(?=[)\s]|$)/gi

export function safeErrorFile(filename?: string): string {
  if (!filename) return ''
  // Strip query/hash first (zero URL secrets), keep basename only for code assets.
  const clean = filename.split(/[?#]/, 1)[0] ?? ''
  const base = clean.split('/').pop() ?? ''
  if (!/\.(?:m?js|cjs|ts|tsx|jsx|html|wasm)$/i.test(base)) return ''
  return base.slice(0, 64)
}

function originOfUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'capacitor:') {
      return `${u.protocol}//${u.host}`.toLowerCase()
    }
    return null
  } catch {
    return null
  }
}

export function scrubClientErrorText(raw: string): string {
  return raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/((?:https?|wss?|capacitor):\/\/[^\s?#)'"`]+)[?#][^\s)'"`]*/gi, '$1')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]')
    .trim()
    .slice(0, 320)
}

export interface StackInspection {
  foreignOrInjected: boolean
  ownLoc: string
}

const CHROME_FRAME_RE = /^\s*at\s+/
const GECKO_WEBKIT_FRAME_RE =
  /^[A-Za-z0-9_$.<>/* -]{0,80}@(?:(?:https?|capacitor|blob|file|chrome|moz|safari|webkit):\/\/|\[native code\]|[^\s]*:\d+|$)/i
const NATIVE_BUILTIN_FRAME_RE = /^\s*at\s+[^\n]*\(<anonymous>\)\s*$|@\[native code\]\s*$/i

function firstNonNativeStackFrame(stack: string): string {
  for (const line of stack.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (!CHROME_FRAME_RE.test(line) && !GECKO_WEBKIT_FRAME_RE.test(trimmed)) continue
    if (NATIVE_BUILTIN_FRAME_RE.test(trimmed)) continue
    return trimmed
  }
  return ''
}

/**
 * Inspect an Error stack against `ownOrigin`:
 * - Rejects extension/injected schemes anywhere in the stack.
 * - For `where === 'page'`, rejects stacks whose throwing top frame is an injected/eval/VM frame
 *   (`<anonymous>:line:col`, `VM123:line:col`, `eval`) or a foreign-origin URL, even if an own-origin
 *   frame sits below it as caller (e.g. an extension hooking a DOM event or fetch). Native builtin top
 *   frames without `:line:col` (e.g. `at JSON.parse (<anonymous>)`) still pass through to the caller.
 * - Rejects frames hosted on foreign origins when no own-origin frame is present.
 * - For `where === 'page'`, also rejects anonymous/eval-only injected stacks with zero own-origin frames.
 * - Returns the first safe `basename:line[:col]` from our own origin so `unhandledrejection` alerts
 *   pinpoint the exact site inside minified bundles.
 */
export function inspectErrorStack(stack: string, ownOrigin: string, strictPageOrigin: boolean): StackInspection {
  if (!stack) return { foreignOrInjected: false, ownLoc: '' }
  if (EXTENSION_OR_INJECTED_RE.test(stack)) return { foreignOrInjected: true, ownLoc: '' }

  const normOwn = ownOrigin ? ownOrigin.toLowerCase() : ''
  let ownLoc = ''
  let sawAnyUrl = false
  let sawOwnUrl = false

  if (strictPageOrigin) {
    const topFrame = firstNonNativeStackFrame(stack)
    if (topFrame) {
      if (INJECTED_TOP_FRAME_RE.test(topFrame)) {
        return { foreignOrInjected: true, ownLoc: '' }
      }
      if (normOwn) {
        URL_IN_STACK_RE.lastIndex = 0
        let topHasUrl = false
        let topHasOwnUrl = false
        let tu: RegExpExecArray | null
        while ((tu = URL_IN_STACK_RE.exec(topFrame)) !== null) {
          const orig = originOfUrl(tu[0])
          if (!orig) continue
          topHasUrl = true
          if (orig === normOwn) topHasOwnUrl = true
        }
        if (topHasUrl && !topHasOwnUrl) {
          return { foreignOrInjected: true, ownLoc: '' }
        }
      }
    }
  }

  if (normOwn) {
    OWN_URL_LOC_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = OWN_URL_LOC_RE.exec(stack)) !== null) {
      const url = m[1]!
      const line = m[2]!
      const col = m[3]
      const orig = originOfUrl(url)
      if (!orig) continue
      sawAnyUrl = true
      if (orig === normOwn) {
        sawOwnUrl = true
        if (!ownLoc) {
          const base = safeErrorFile(url)
          if (base) ownLoc = col ? `${base}:${line}:${col}` : `${base}:${line}`
        }
      }
    }
    if (!sawAnyUrl) {
      URL_IN_STACK_RE.lastIndex = 0
      let u: RegExpExecArray | null
      while ((u = URL_IN_STACK_RE.exec(stack)) !== null) {
        const orig = originOfUrl(u[0])
        if (!orig) continue
        sawAnyUrl = true
        if (orig === normOwn) sawOwnUrl = true
      }
    }
    if (sawAnyUrl && !sawOwnUrl) {
      return { foreignOrInjected: true, ownLoc: '' }
    }
    if (strictPageOrigin && !sawOwnUrl && FRAME_LINE_RE.test(stack)) {
      return { foreignOrInjected: true, ownLoc: '' }
    }
  }

  return { foreignOrInjected: false, ownLoc }
}

/** Two reports with the same key are the same trouble: the numbers after « more: » change with each one. */
export const reportKey = (where: string, message: string): string => `${where}:${message.replace(/ more: .*$/, '').slice(0, 96)}`

export function prepareClientErrorReport(
  where: string,
  error: unknown,
  meta: { filename?: string; lineno?: number; colno?: number } | undefined,
  ownOrigin: string,
): string | null {
  const filename = meta?.filename ?? ''
  const stack = error instanceof Error ? (error.stack ?? '') : ''
  if (EXTENSION_OR_INJECTED_RE.test(filename) || EXTENSION_OR_INJECTED_RE.test(stack)) return null

  const normOwn = ownOrigin ? ownOrigin.toLowerCase() : ''
  if (filename && normOwn) {
    const fileOrigin = originOfUrl(filename)
    if (fileOrigin && fileOrigin !== normOwn) return null
  }

  const name = error instanceof Error ? error.name : ''
  const rawMessage = error instanceof Error ? error.message : String(error)
  if (EXTENSION_OR_INJECTED_RE.test(rawMessage)) return null
  if (NOISE_NAME_RE.test(name)) return null
  if (NOISE_MESSAGE_RE.test(rawMessage) && !ACTIONABLE_LOAD_RE.test(rawMessage)) return null

  const inspected = inspectErrorStack(stack, normOwn, where === 'page')
  if (inspected.foreignOrInjected) return null

  let message = scrubClientErrorText(rawMessage)
  if (message.length < 4) return null

  const fileBase = safeErrorFile(filename)
  const loc = fileBase
    ? (meta?.lineno ? (meta?.colno ? `${fileBase}:${meta.lineno}:${meta.colno}` : `${fileBase}:${meta.lineno}`) : fileBase)
    : inspected.ownLoc
  if (loc) message = `${message} (${loc})`

  return message
}
