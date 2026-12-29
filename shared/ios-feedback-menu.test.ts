import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const views = new URL('../clients/ios/App/RooftopApp/Sources/RooftopApp/Views/', import.meta.url)
const read = (file: string) => readFileSync(new URL(file + '.swift', views), 'utf8')

test('iOS only captures feedback after choosing the labelled menu item or the profile action', () => {
  for (const screen of ['Home', 'Messages', 'Servers']) {
    const source = read(`${screen}/${screen}View`)
    expect(source).not.toContain('openFeedbackWithSnapshot(')
    expect(source).toContain(screen === 'Servers' ? 'FeedbackMenuItem()' : 'FeedbackMenu()')
  }
  const menu = read('Common/FeedbackAndWhatsNewSheets')
  expect(menu).toContain('Label(app.l10n.sendFeedback,')
  expect(menu).toContain('app.openFeedbackWithSnapshot()')
  expect(read('Profile/ProfileView')).toContain('app.openFeedbackWithSnapshot()')
})
