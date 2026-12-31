import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const page = readFileSync(resolve(import.meta.dir, 'page.ts'), 'utf8')

test('Administration opens the self-hosted VPS admin on standalone servers', () => {
  expect(page).toContain("if (net.info?.standalone) serverSettings.openModal({ tab: 'hosting_auth' })")
})

test('Administration keeps the hosted team admin page everywhere else', () => {
  expect(page).toContain('else openTeamPage()')
})
