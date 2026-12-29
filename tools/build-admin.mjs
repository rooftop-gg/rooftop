/**
 * Emits the static /admin bundle (door + auth-gated app assets + favicon + locales)
 * from server/admin/ui/bundle.ts into dist/server-web/admin for embedded server binaries.
 * Works identically under Node and Bun via esbuild.
 */
import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

export async function emitAdminStatic(outRoot) {
  const built = await build({
    entryPoints: [join(root, 'server/admin/ui/bundle.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
  })
  const code = built.outputFiles[0].text
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const bundle = mod.buildAdminBundle()
  const adminDir = join(outRoot, 'admin')
  const langDir = join(adminDir, 'lang')
  const doorLangDir = join(adminDir, 'door-lang')
  mkdirSync(langDir, { recursive: true })
  mkdirSync(doorLangDir, { recursive: true })
  writeFileSync(join(adminDir, 'door.html'), bundle.doorHtml)
  writeFileSync(join(adminDir, 'door.css'), bundle.doorCss)
  writeFileSync(join(adminDir, 'door.js'), bundle.doorJs)
  writeFileSync(join(adminDir, 'app.html'), bundle.appHtml)
  writeFileSync(join(adminDir, 'admin.css'), bundle.css)
  writeFileSync(join(adminDir, 'admin.js'), bundle.js)
  writeFileSync(join(adminDir, 'favicon.svg'), bundle.favicon)
  writeFileSync(join(outRoot, 'favicon.svg'), bundle.favicon)
  for (const [code, json] of Object.entries(bundle.langs || {})) {
    writeFileSync(join(langDir, `${code}.json`), json)
  }
  for (const [code, json] of Object.entries(bundle.doorLangs || {})) {
    writeFileSync(join(doorLangDir, `${code}.json`), json)
  }
  return bundle
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(root, 'dist', 'server-web')
  const bundle = await emitAdminStatic(out)
  console.log(`  admin static (${bundle.hash}) -> ${join(out, 'admin')}`)
}
