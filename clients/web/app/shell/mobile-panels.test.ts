import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('mobile Inventory panel isolation', () => {
  test('phone.css isolates underlying views for #lootpanel on compact viewports', () => {
    const css = read('clients/web/app/shell/phone.css')
    expect(css).toContain('html.sober #win.compact #lootpanel:not([hidden]) ~ :is(.col, #contactbook, #spacerail, #homeview, #homedock, #memberspanel, #membersbackdrop)')
    expect(css).toContain('html.sober #win.compact:not(.home-open):is(.inroom, .dm) #lootpanel')
    expect(css).toContain('html.sober #win.has-mobtabs #lootpanel { bottom: calc(60px + var(--safe-bottom)) }')
  })

  test('index.html places #lootpanel before the sibling views hidden by ~', () => {
    const html = read('clients/web/index.html')
    const lootIdx = html.indexOf('id="lootpanel"')
    expect(lootIdx).toBeGreaterThan(-1)
    for (const marker of ['id="spacerail"', 'id="contactbook"', 'id="homedock"', 'id="membersbackdrop"', 'id="memberspanel"', 'class="col"']) {
      expect(html.indexOf(marker)).toBeGreaterThan(lootIdx)
    }
  })
})
