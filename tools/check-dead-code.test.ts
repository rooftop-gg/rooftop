import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  checkBlanketRustAllows,
  checkDeadAdminLangKeys,
  checkDeadAndroidI18nProps,
  checkDeadAssets,
  checkDeadCssClasses,
  checkDeadKotlinHelpers,
  checkDeadLangKeys,
  checkDeadProtocolEvents,
  checkDeadRustCratePubFns,
  checkDeadServerRoutes,
  checkDeadSwiftHelpers,
  checkDeadSwiftLocals,
  checkDeadTsExports,
  checkDeadWordsKeys,
  checkUnusedDependencies,
  REPO_ROOT,
  runDeadCodeAudit,
} from './check-dead-code.ts'

function withTempRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-dead-code-'))
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, content, 'utf8')
    }
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('tools/check-dead-code.ts', () => {
  test('catches dead TS value/type exports (including admin, self-recursive, and shadowed names) while keeping live exports', () => {
    withTempRepo(
      {
        'clients/web/a.ts': [
          'export function liveHelper() { return 1 }',
          'export function usedInternallyOnly() { return 2 }',
          'export function caller() { return usedInternallyOnly() }',
          '// deadExport mentioned only in a comment must still be caught',
          'export function deadExport(n: number): number { return n > 0 ? deadExport(n - 1) : 0 }',
          'export type DeadTypeAlias = { a: string }',
          'export type LiveTypeAlias = { b: number }',
        ].join('\n'),
        'server/admin/ui/look.ts': 'export function deadAdminHelper() { return 0 }\n',
        'clients/web/main.ts': [
          "import { liveHelper, caller, type LiveTypeAlias } from './a'",
          'const x: LiveTypeAlias = { b: liveHelper() + caller() }',
          'console.log(x)',
        ].join('\n'),
        'clients/web/unrelated.ts': [
          '// Local variable with the same name in an unrelated file must NOT mask a dead export',
          'export function other() { const deadExport = 1; return deadExport }',
        ].join('\n'),
      },
      (root) => {
        const findings = checkDeadTsExports(root)
        expect(findings.map((f) => f.symbol).sort()).toEqual(['DeadTypeAlias', 'deadAdminHelper', 'deadExport', 'other'])
      },
    )
  })

  test('catches unused and unbalanced keys in clients/web/words.ts while keeping referenced keys', () => {
    withTempRepo(
      {
        'clients/web/words.ts': [
          "const fr = { ok: 'OK', staleWord: 'Vieux', onlyFr: 'Seul' }",
          "const en = { ok: 'OK', staleWord: 'Old' }",
          'export const words = () => en',
        ].join('\n'),
        'clients/web/app.ts': "import { words } from './words'\nconsole.log(words().ok)\n",
      },
      (root) => {
        const findings = checkDeadWordsKeys(root)
        expect(findings.map((f) => f.symbol).sort()).toEqual(['onlyFr', 'staleWord'])
      },
    )
  })

  test('catches orphan translation keys and placeholder mismatches in shared/lang and server/admin/ui/lang', () => {
    withTempRepo(
      {
        'clients/web/ui.ts': [
          'const tr = (_fr: string, en: string) => en',
          "export const a = tr('Bonjour', 'Hello')",
          "export const b = (n: string) => tr(`Salut ${n}`, `Hi ${n}`)",
          "export const c = 'Control how you see other people\\'s fonts.'",
        ].join('\n'),
        'clients/ios/App/RooftopApp/Sources/RooftopApp/Sample.swift': 'let s = "Welcome \\(userName)!"\n',
        'shared/lang/es.json': JSON.stringify(
          {
            Hello: 'Hola',
            'Hi {0}': 'Hola {0}',
            "Control how you see other people's fonts.": 'Controla fuentes.',
            'Welcome {0}!': 'Bienvenido {0}!',
            'Orphan Deleted Label': 'Etiqueta borrada',
            'Bad Hole {0}': 'Sin hueco',
          },
          null,
          2,
        ),
        'server/admin/ui/script/users.ts': "export const label = 'Live admin label'\n",
        'server/admin/ui/lang/es.json': JSON.stringify(
          {
            'Live admin label': 'Etiqueta viva',
            'Dead admin label': 'Etiqueta muerta',
          },
          null,
          2,
        ),
      },
      (root) => {
        expect(checkDeadLangKeys(root).map((f) => `${f.category}:${f.symbol}`).sort()).toEqual([
          'lang-orphan:Bad Hole {0}',
          'lang-orphan:Orphan Deleted Label',
          'lang-placeholder:Bad Hole {0}',
        ])
        expect(checkDeadAdminLangKeys(root).map((f) => `${f.category}:${f.symbol}`)).toEqual([
          'admin-lang-orphan:Dead admin label',
        ])
      },
    )
  })

  test('catches dead Rust crate pub fn and unscoped blanket #[allow(dead_code)] while allowing cfg_attr and documented contracts', () => {
    withTempRepo(
      {
        'clients/desktop/crates/rooftop-core/src/lib.rs': [
          'pub fn live_core_fn() -> u32 { 1 }',
          '// dead_core_fn mentioned in a comment is still dead',
          'pub fn dead_core_fn() -> u32 { 2 }',
          '#[cfg_attr(not(target_os = "windows"), allow(dead_code))]',
          'fn win_only() {}',
          '#[allow(dead_code)] // allow-dead-code: documented contract',
          'struct ContractOk { x: u32 }',
          '#[allow(dead_code)]',
          'struct SilentBypass { y: u32 }',
          '#[cfg(test)]',
          'mod tests {',
          '    pub fn test_only_helper() {}',
          '}',
        ].join('\n'),
        'clients/desktop/src/main.rs': 'fn main() { let _ = rooftop_core::live_core_fn(); }\n',
      },
      (root) => {
        expect(checkDeadRustCratePubFns(root).map((f) => f.symbol)).toEqual(['dead_core_fn'])
        expect(checkBlanketRustAllows(root).map((f) => `${f.line}:${f.symbol}`)).toEqual(['8:dead_code'])
      },
    )
  })

  test('catches dead Swift helpers, L10n properties, extraTranslations orphans, and unused Swift locals', () => {
    withTempRepo(
      {
        'clients/ios/App/RooftopApp/Sources/RooftopApp/Core/Helper.swift': [
          'final class Foo {',
          '    func liveSwiftHelper() {',
          '        let liveLocal = 1',
          '        let deadLocal = 2',
          '        let _ = 3',
          '        print(liveLocal)',
          '    }',
          '    func deadSwiftHelper() {}',
          '    override func customOverride() {}',
          '}',
          'extension Foo: UITextFieldDelegate {',
          '    func textFieldDidBeginEditing(_ textField: UITextField) {}',
          '}',
        ].join('\n'),
        'clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/L10n.swift': [
          'public struct L10n {',
          '    public var liveWord: String { "Live" }',
          '    public var deadWord: String { "Dead" }',
          '    private static let extraTranslations: [String: Row] = [',
          '        "Used extra": .init(es: "Usado"),',
          '        "Orphan extra": .init(es: "Huérfano"),',
          '    ]',
          '}',
        ].join('\n'),
        'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Main.swift':
          'func main(f: Foo, l: L10n) { f.liveSwiftHelper(); _ = l.liveWord; _ = l.t("Utilisé", "Used extra") }\n',
      },
      (root) => {
        expect(checkDeadSwiftHelpers(root).map((f) => `${f.category}:${f.symbol}`).sort()).toEqual([
          'swift-func:deadSwiftHelper',
          'swift-l10n-extra:Orphan extra',
          'swift-l10n:deadWord',
        ])
        expect(checkDeadSwiftLocals(root).map((f) => f.symbol)).toEqual(['deadLocal'])
      },
    )
  })

  test('catches dead Kotlin helpers and unused Android i18n data class properties', () => {
    withTempRepo(
      {
        'clients/android/app/src/main/java/gg/rooftop/Rooftop/core/Helper.kt': [
          'class Pool {',
          '    fun liveKotlinHelper(): Int = 1',
          '    fun deadKotlinHelper(): Int = 2',
          '    override fun overriddenCallback() {}',
          '}',
          '@Preview',
          '@Composable',
          'fun PreviewCard() {}',
        ].join('\n'),
        'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n/Strings.kt': [
          'data class Strings(',
          '    val usedTitle: String,',
          '    val deadTitle: String,',
          ')',
          'val EN = Strings(usedTitle = "Hi", deadTitle = "Bye")',
        ].join('\n'),
        'clients/android/app/src/main/java/gg/rooftop/Rooftop/Main.kt':
          'fun main(p: Pool, s: Strings) { p.liveKotlinHelper(); println(s.usedTitle) }\n',
      },
      (root) => {
        expect(checkDeadKotlinHelpers(root).map((f) => f.symbol)).toEqual(['deadKotlinHelper'])
        expect(checkDeadAndroidI18nProps(root).map((f) => f.symbol)).toEqual(['deadTitle'])
      },
    )
  })

  test('catches unused npm/Cargo dependencies and orphan CSS classes while preserving dynamic prefixes', () => {
    withTempRepo(
      {
        'package.json': JSON.stringify({
          dependencies: { 'live-pkg': '^1.0.0', 'dead-pkg': '^1.0.0' },
          devDependencies: { '@types/live-pkg': '^1.0.0' },
        }),
        'clients/web/app.ts': [
          "import 'live-pkg'",
          'export const cls = (n: number) => `used-cls tag-${n}`',
        ].join('\n'),
        'clients/web/style.css': [
          '.used-cls { color: red; }',
          '.tag-new { color: green; }',
          '.orphan-cls { display: none; }',
        ].join('\n'),
        'clients/desktop/Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n[package]\nname = "app"\n[dependencies]\nlive-crate = "1"\ndead-crate = "1"\n',
        'clients/desktop/src/main.rs': 'fn main() { let _ = live_crate::go(); }\n',
      },
      (root) => {
        expect(checkUnusedDependencies(root).map((f) => `${f.file}:${f.symbol}`).sort()).toEqual([
          'clients/desktop/Cargo.toml:dead-crate',
          'package.json:dead-pkg',
        ])
        expect(checkDeadCssClasses(root).map((f) => f.symbol)).toEqual(['.orphan-cls'])
      },
    )
  })

  test('catches dead server HTTP routes, orphan protocol events, and unreferenced assets across web, Android, and iOS', () => {
    withTempRepo(
      {
        'server/routes.ts': [
          "export function handle(pathname: string) {",
          "  if (pathname === '/api/live') return 1",
          "  if (pathname === '/api/zombie') return 2",
          "  if (pathname === '/api/health') return 3",
          "  return 0",
          "}",
        ].join('\n'),
        'clients/web/api.ts': "export const ping = () => fetch('/api/live')\n",
        'shared/protocol.ts': [
          "export type ClientMessage = { t: 'live_msg' } | { t: 'ghost_msg' }",
        ].join('\n'),
        'server/ws.ts': "export const on = (t: string) => t === 'live_msg' || t === 'ghost_msg'\n",
        'clients/web/ws.ts': "export const send = () => ({ t: 'live_msg' })\n",
        'clients/web/public/used.png': 'x',
        'clients/web/public/orphan.png': 'x',
        'clients/web/public/cat-0.webp': 'x',
        'clients/web/img.ts': "export const u = 'used.png'; export const c = (i: number) => `cat-${i}.webp`\n",
        'clients/android/app/src/main/res/drawable/ic_live.xml': '<vector/>',
        'clients/android/app/src/main/res/drawable/ic_dead.xml': '<vector/>',
        'clients/android/app/src/main/java/App.kt': 'val a = R.drawable.ic_live\n',
        'clients/ios/App/Assets.xcassets/LiveImg.imageset/a.png': 'x',
        'clients/ios/App/Assets.xcassets/DeadImg.imageset/a.png': 'x',
        'clients/ios/App/View.swift': 'let img = Image("LiveImg")\n',
        // A family opened by id: the id is written in the app, in the tests alone, or nowhere.
        'clients/ios/App/Sources/Resources/box-horn.mp3': 'x',
        'clients/ios/App/Sources/Resources/box-tested.mp3': 'x',
        'clients/ios/App/Sources/Resources/box-gone.mp3': 'x',
        'clients/ios/App/Sources/Box.swift': 'let ids = ["horn"]; let u = url("box-\\(id)")\n',
        'clients/ios/App/Tests/BoxTests.swift': 'let t = "tested"\n',
      },
      (root) => {
        expect(checkDeadServerRoutes(root).map((f) => f.symbol)).toEqual(['/api/zombie'])
        expect(checkDeadProtocolEvents(root).map((f) => f.symbol)).toEqual(['ghost_msg'])
        expect(checkDeadAssets(root).map((f) => f.symbol).sort()).toEqual(['DeadImg', 'box-gone.mp3', 'box-tested.mp3', 'ic_dead', 'orphan.png'])
      },
    )
  })

  test('catches unscoped #[allow(dead_code)] inside rooftop-crypto too', () => {
    withTempRepo(
      {
        'clients/desktop/crates/rooftop-crypto/src/mobile_engine.rs': '#[allow(dead_code)]\nstruct Ghost { x: u32 }\n',
      },
      (root) => {
        expect(checkBlanketRustAllows(root).map((f) => f.file)).toEqual([
          'clients/desktop/crates/rooftop-crypto/src/mobile_engine.rs',
        ])
      },
    )
  })

  test('live repository passes dead-code gate with zero findings', () => {
    const findings = runDeadCodeAudit(REPO_ROOT)
    expect(findings).toEqual([])
  }, 30_000)
})
