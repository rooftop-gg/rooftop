import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('Web Loot overlay and Invisible presence hardening', () => {
  test('paintHomeDock does not float a duplicate dock over #contactbook when Loot is open with sidebar', () => {
    const dock = read('clients/web/app/voice/user-dock.ts')
    expect(dock).not.toContain('|| lootPanel.isOpen()')
    expect(dock).toContain("&& !win.classList.contains('has-sidebar')")
    expect(dock).toContain('const subText = myStatusLine()')
    expect(dock).toContain('myStatusLine(),')
  })

  test('own profile card, mobile tab, Home dot, #me, and dock active state style Invisible consistently', () => {
    const profileCard = read('clients/web/app/friends/profile-card.ts')
    expect(profileCard).toContain('} else if (isSelf) {')
    expect(profileCard).toContain('statusClass = myStatus()')
    expect(profileCard).toContain('statusText = myStatusLine()')

    expect(read('clients/web/app/shell/menus.css')).toContain('.pcard-dot.invisible')
    expect(read('clients/web/app/shell/phone.css')).toContain('.mobtab-dot.tone-invisible')
    expect(read('clients/web/app/shell/home.css')).toContain('.hv-presence-dot.tone-invisible')
    expect(read('clients/web/app/voice/screens.css')).toContain('#me .presence .dot.off')
    expect(read('clients/web/app/spaces/column.css')).toContain('.udock-profile:is(:hover, .on) .cb-ava[data-status=invisible] .cb-dot')
  })

  test('clients/desktop/tools/dist-mac.sh never declares games category or LSSupportsGameMode', () => {
    const sh = read('clients/desktop/tools/dist-mac.sh')
    expect(sh).toContain('<key>LSApplicationCategoryType</key><string>public.app-category.social-networking</string>')
    expect(sh).not.toContain('public.app-category.games')
    expect(sh).not.toContain('LSSupportsGameMode')
  })
})
