import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8')

describe('Android native Kotlin category rename', () => {
  // The message itself is checked by ServerSettingsTest.kt.
  test('a rename is one of the changes of a server, sent to the server on screen', () => {
    const change = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/model/ServerChange.kt')
    expect(change).toContain('class RenameCategory(')
    const vm = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopViewModel.kt')
    expect(vm).toContain('viewPlaceSocket.send(change.message)')
  })

  test('a category is renamed in the window that makes rooms, for those who may, and the app sends the change', () => {
    const screen = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ServersScreen.kt')
    expect(screen).toContain('sp.categories')
    expect(screen).toContain('if (sp.caps?.manageChannels == true && (showCreateChannel || renamingCategory != null)) {')
    expect(screen).toContain('RoomSheet(sp.channels, sp.categories, renamingCategory')
    expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/RoomSheet.kt')).toContain('ServerChange.RenameCategory(')
    expect(read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt')).toContain('viewModel::changeServer')
  })

  test('Strings.kt defines renameCategory across all base languages including Arabic and Traditional Chinese', () => {
    const strings = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n/Strings.kt')
    expect(strings).toContain('val renameCategory: String,')
    expect(strings.match(/renameCategory\s*=/g)?.length).toBe(9)
  })
})
