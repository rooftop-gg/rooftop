// The same page outside the desktop app: `web` for a browser (served at rooftop.gg/app/, with the site's
// visit counter and its icon), `phone` for the Android and iOS shells (the page lives on the phone).
import { build as vite } from 'vite'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emitAdminStatic } from './build-admin.mjs'
import { generateThirdPartyNotices } from './generate-third-party-notices.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const target = process.argv[2] === 'phone' ? 'phone' : process.argv[2] === 'server' ? 'server' : 'web'
const out = join(root, 'dist', target === 'web' ? 'web/app' : target === 'server' ? 'server-web' : 'phone')

// Hosted browser client served at rooftop.gg/app/ (strictly zero third-party scripts on the E2EE origin).
const tab = {
  name: 'tab',
  transformIndexHtml: (html) => html
    .replace('<head>', '<head>\n<base href="/app/">')
    .replace('<title>Rooftop</title>', `<title>Rooftop</title>
<meta name="theme-color" content="#0A0A0C">
<link rel="icon" href="icon.png">
<link rel="apple-touch-icon" href="icon.png">`),
}

// Self-hosted server bundle: served from `/`, zero external analytics.
const selfHost = {
  name: 'self-host',
  transformIndexHtml: (html) => html
    .replace('<head>', '<head>\n<base href="/">')
    .replace('<title>Rooftop</title>', `<title>Rooftop</title>
<meta name="theme-color" content="#0A0A0C">
<link rel="icon" href="icon.png">
<link rel="apple-touch-icon" href="icon.png">`),
}

// A test's build for the iPhone simulator only: no inspector opens on it from here, so the page asks its test what to do.
const driver = JSON.parse(process.env.ROOFTOP_TEST_CONFIG ?? '{}').driver
const driven = {
  name: 'driven',
  transformIndexHtml: (html) => html
    .replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'")
    .replace('</head>', '<script src="driver.js"></script></head>'),
}

await vite({
  configFile: join(root, 'vite.config.ts'),
  logLevel: 'warn',
  build: { outDir: out, emptyOutDir: true },
  plugins: target === 'web' ? [tab] : target === 'server' ? [selfHost] : driver ? [driven] : [],
})
if (target === 'phone' && driver) {
  writeFileSync(join(out, 'driver.js'), `(async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  for (;;) {
    try {
      const job = await (await fetch(${JSON.stringify(driver)} + '/next')).json()
      if (!job.code) continue
      const said = { id: job.id }
      try { said.value = await (0, eval)(job.code) } catch (error) { said.error = String(error?.stack ?? error) }
      await fetch(${JSON.stringify(driver)} + '/done', { method: 'POST', body: JSON.stringify(said) })
    } catch { await wait(300) }
  }
})()
`)
}
if (target === 'web' || target === 'server') {
  copyFileSync(join(root, 'resources/icons/256x256.png'), join(out, 'icon.png'))
  mkdirSync(join(out, 'assets/fonts'), { recursive: true })
  copyFileSync(join(root, 'LICENSES/OFL-1.1.txt'), join(out, 'assets/fonts/OFL-1.1.txt'))
  copyFileSync(join(root, 'NOTICE'), join(out, 'NOTICE.txt'))
  writeFileSync(join(out, 'THIRD-PARTY-LICENSES.txt'), generateThirdPartyNotices({ root, target }))
}
if (target === 'server') {
  await emitAdminStatic(out)
}
const override = process.env.ROOFTOP_BUILD_VERSION?.trim()
if (override && !/^\d+(?:\.\d+)*$/.test(override)) {
  throw new Error(`Invalid ROOFTOP_BUILD_VERSION: ${override}`)
}
const buildVersion = override || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
// Which version the page is: web exposes version.json for status checks; phone exposes it for signed OTA packaging.
if (target === 'web') writeFileSync(join(out, 'version.json'), JSON.stringify({ version: buildVersion }))
if (target === 'phone') writeFileSync(join(out, 'version.json'), JSON.stringify({ version: buildVersion, shellAbi: 1 }))
if (target === 'web') {
  writeFileSync(join(root, 'dist/web/_headers'), [
    '/app/*',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: geolocation=(), payment=(), usb=()',
    "  Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
    '',
    '/admin/*',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  Referrer-Policy: no-referrer',
    '  Permissions-Policy: geolocation=(), payment=(), usb=()',
    "  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    '',
  ].join('\n'))
}
