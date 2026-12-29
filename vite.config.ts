import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { number } from './shared/notes.ts'

const versionOverride = process.env.ROOFTOP_BUILD_VERSION?.trim()
if (versionOverride && !/^\d+(?:\.\d+)*$/.test(versionOverride)) {
  throw new Error(`Invalid ROOFTOP_BUILD_VERSION: ${versionOverride}`)
}
const buildVersion = versionOverride
  || (JSON.parse(readFileSync(fileURLToPath(new URL('package.json', import.meta.url)), 'utf8')) as { version: string }).version

export default defineConfig({
  root: fileURLToPath(new URL('clients/web', import.meta.url)),
  base: './',
  // Addresses for a test build of the phone apps; a real build has none.
  define: { __ROOFTOP_CONFIG__: process.env.ROOFTOP_TEST_CONFIG ?? 'null', __ROOFTOP_VERSION__: JSON.stringify(number(buildVersion)) },
  // Where it goes is tools/build-web.mjs's choice: the browser's page or the phones'.
  build: { target: 'es2023', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 },
})
