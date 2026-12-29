import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { readRustModule } from './rust-source'

// The desktop app (Rust) keeps its own copy of the wire messages. The parity test checks their tags; this one checks
// their fields, message by message: a field the desktop reads that the server never sends (or sends only sometimes
// while the desktop requires it) drops the whole message on the desktop, without a word.

const ROOT = resolve(import.meta.dir, '..')
type Fields = Map<string, { optional: boolean }>

/** Each tag of a union in shared/protocol.ts and its fields; members sharing a tag (one per `op`) are merged. */
function tsMessages(name: string): Map<string, Fields> {
  const file = join(ROOT, 'shared/protocol.ts')
  const program = ts.createProgram([file], { strict: true, noEmit: true })
  const checker = program.getTypeChecker()
  const sf = program.getSourceFile(file)!
  const alias = sf.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === name)
  expect(alias).toBeDefined()
  const type = checker.getTypeAtLocation(alias!.name)
  const out = new Map<string, Fields>()
  for (const member of type.isUnion() ? type.types : [type]) {
    const tProp = member.getProperty('t')
    if (!tProp) continue
    const tType = checker.getTypeOfSymbol(tProp)
    for (const tt of tType.isUnion() ? tType.types : [tType]) {
      if (!tt.isStringLiteral()) continue
      const fields: Fields = new Map()
      for (const p of member.getProperties()) {
        if (p.name !== 't') fields.set(p.name, { optional: (p.flags & ts.SymbolFlags.Optional) !== 0 })
      }
      const seen = out.get(tt.value)
      if (seen) {
        for (const [k, v] of seen) fields.set(k, { optional: v.optional || !fields.has(k) || fields.get(k)!.optional })
        for (const k of fields.keys()) if (!seen.has(k)) fields.set(k, { optional: true })
      }
      out.set(tt.value, fields)
    }
  }
  return out
}

/** Each variant of a serde enum in clients/desktop/crates/rooftop-core/src/protocol.rs (tagged by `t`, snake_case) and its wire fields. */
function rsMessages(name: string): Map<string, Fields> {
  const src = readRustModule(join(ROOT, 'clients/desktop/crates/rooftop-core/src/protocol.rs'))
  const start = src.indexOf(`pub enum ${name} {`)
  expect(start).toBeGreaterThan(-1)
  const snake = (s: string) => s.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase()
  const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
  const attr = (attrs: string[], key: string) =>
    attrs.map((a) => a.match(new RegExp(`\\b${key}\\s*=\\s*"([^"]+)"`))).find(Boolean)?.[1] ?? null
  const out = new Map<string, Fields>()
  let depth = 0
  let attrs: string[] = []
  let fields: Fields | null = null
  let renameAll: string | null = null
  for (const raw of src.slice(start).split('\n').slice(1)) {
    const s = raw.trim()
    if (depth === 0 && s === '}') break
    if (s === '' || s.startsWith('//')) continue
    if (s.startsWith('#[')) {
      attrs.push(s)
      continue
    }
    if (depth === 0) {
      const vm = s.match(/^([A-Z][A-Za-z0-9_]*)\s*(\{|\(|,)/)
      if (vm && !attrs.some((a) => /serde\((other|skip)\)/.test(a))) {
        fields = new Map()
        out.set(attr(attrs, 'rename') ?? snake(vm[1]!), fields)
        renameAll = attr(attrs, 'rename_all')
      } else fields = null
    } else if (depth === 1 && fields) {
      const fm = s.match(/^(?:pub\s+)?(?:r#)?([a-z_][a-z0-9_]*)\s*:\s*(.*)$/)
      if (fm) {
        const wire = attr(attrs, 'rename') ?? (renameAll === 'camelCase' ? camel(fm[1]!) : fm[1]!)
        const optional = attrs.some((a) => /serde\([^)]*\bdefault\b/.test(a)) || /^Option</.test(fm[2]!)
        fields.set(wire, { optional })
      }
    }
    attrs = []
    for (const ch of s.replace(/"(?:\\.|[^"\\])*"/g, '')) {
      if ('{(<['.includes(ch)) depth++
      else if ('})>]'.includes(ch)) depth--
    }
  }
  return out
}

// Fields the desktop sends that the protocol does not declare, each with why.
const ALLOWED_RS_ONLY_CLIENT_FIELDS = new Set([
  'hello.device', // what runs this client; the home server reads it, a place server ignores it
])

test('every field the desktop reads is one the server sends, and required only when the server always sends it', () => {
  const tsm = tsMessages('ServerMessage')
  const rsm = rsMessages('ServerMessage')
  expect(rsm.get('welcome')?.has('me')).toBe(true)
  const drift: string[] = []
  for (const [tag, rf] of rsm) {
    const tf = tsm.get(tag)
    if (!tf) continue // tags themselves are checked in parity.test.ts
    for (const [f, { optional }] of rf) {
      const sent = tf.get(f)
      if (!sent) drift.push(`${tag}.${f}: the desktop reads it, the server never sends it`)
      else if (!optional && sent.optional) drift.push(`${tag}.${f}: the desktop requires it, the server may leave it out`)
    }
  }
  expect(drift).toEqual([])
})

test('every field the desktop sends is declared, and every field the server requires is sent', () => {
  const tsm = tsMessages('ClientMessage')
  const rsm = rsMessages('ClientMessage')
  expect(rsm.get('hello')?.has('protocol')).toBe(true)
  const drift: string[] = []
  for (const [tag, rf] of rsm) {
    const tf = tsm.get(tag)
    if (!tf) continue
    for (const f of rf.keys()) {
      if (!tf.has(f) && !ALLOWED_RS_ONLY_CLIENT_FIELDS.has(`${tag}.${f}`)) drift.push(`${tag}.${f}: sent by the desktop, not in the protocol`)
    }
    for (const [f, { optional }] of tf) {
      if (!optional && !rf.has(f)) drift.push(`${tag}.${f}: required by the protocol, never sent by the desktop`)
    }
  }
  expect(drift).toEqual([])
})
