import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')

// Phones keep their system's navigation, not words of their own: whoever changes device finds the same door.
test('the way in says the same thing on the web, iPhone and Android', () => {
  const web = read('clients/web/words.ts')
  const phones = { iPhone: read('clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/L10n.swift'), Android: read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n/Strings.kt') }
  const missing: string[] = []
  for (const key of ['accountTitle', 'accountLine', 'sendCode']) {
    const said = [...web.matchAll(new RegExp(`\\b${key}: '([^']+)'`, 'g'))].map((m) => m[1]!)
    expect(said.length).toBe(2)
    for (const [phone, words] of Object.entries(phones)) for (const text of said) if (!words.includes(`"${text}"`)) missing.push(`${phone}: ${text}`)
  }
  expect(missing).toEqual([])
})

// Their name on the iPhone, on Android, then in French and English. With « shared », the desktop and the web say it too, and
// every other language takes it from shared/lang.
const WORDS: [ios: string, android: string, fr: string, en: string, shared?: 'shared'][] = [
  ['dropsAndBadges', 'lootAndBadges', 'Inventaire & Loots', 'Loot & Inventory', 'shared'],
  ['deafen', 'deafen', 'Couper le son', 'Deafen', 'shared'],
  ['liveNow', 'liveVoiceRooms', 'En vocal', 'In voice', 'shared'],
  ['requests', 'friendRequests', "Demandes d'amis", 'Friend requests', 'shared'],
  ['allCaughtUp', 'allCaughtUp', 'Tout est lu.', 'All caught up.', 'shared'],
  ['catchUp', 'catchUp', 'Rattrapage', 'Catch-up', 'shared'],
  ['noOnlineFriends', 'noOnlineFriends', "Aucun ami en ligne pour l'instant", 'No friends online right now'],
  ['showOriginal', 'showOriginal', "Voir l'original", 'Show original', 'shared'],
  ['whatsNew', 'whatsNew', 'Nouveautés', "What's new", 'shared'],
  ['onlineFriends', 'onlineNow', 'Amis en ligne', 'Online friends'],
  ['tabHome', 'tabHome', 'Accueil', 'Home'],
  ['tabServers', 'tabServers', 'Serveurs', 'Servers'],
  ['tabMessages', 'tabMessages', 'Messages', 'Messages'],
  ['tabProfile', 'tabProfile', 'Profil', 'Profile'],
  ['textChannels', 'textChannels', 'Salons texte', 'Text channels'],
  ['voiceChannels', 'voiceChannels', 'Salons vocaux', 'Voice channels'],
  ['messagePlaceholder', 'messageHint', 'Écrire un message…', 'Write a message…'],
  ['noMessagesYet', 'noMessagesYet', "Aucun message ici pour l'instant.", 'No messages here yet.'],
  ['loadOlder', 'loadOlder', 'Messages plus anciens', 'Load older messages'],
  ['changeEmail', 'changeEmail', "Changer d'adresse", 'Change email'],
  ['choosePseudoTitle', 'choosePseudo', 'Choisis ton pseudo', 'Pick your username'],
  ['deleteAccount', 'deleteAccount', 'Supprimer mon compte', 'Delete account'],
  ['leaveVoice', 'disconnect', 'Quitter', 'Leave'],
  ['mute', 'mute', 'Couper le micro', 'Mute'],
  ['unmute', 'unmute', 'Réactiver le micro', 'Unmute'],
  ['undeafen', 'undeafen', 'Réactiver le son', 'Undeafen'],
  ['pinnedMessages', 'pins', 'Messages épinglés', 'Pinned messages'],
  ['devices', 'devices', 'Appareils connectés', 'Connected devices'],
  ['signOut', 'signOut', 'Se déconnecter', 'Sign out'],
]
const LANGS = { fr: 'Fr', en: 'En', es: 'Es', de: 'De', pt: 'PtBr', ja: 'Ja', zh: 'ZhCn' }

test('iPhone and Android call the same thing by the same name, the one of the desktop and the web', () => {
  const ios = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/L10n.swift')
  const android = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n/Strings.kt')
  const wrong: string[] = []
  for (const [onIphone, onAndroid, fr, en, shared] of WORDS) {
    const line = new RegExp(`var ${onIphone}: String \\{\\s*(pick\\(.*\\))`).exec(ios)?.[1] ?? ''
    for (const [lang, name] of Object.entries(LANGS)) {
      const block = android.split(` val ${name}Strings = `)[1]!.split('\n)\n')[0]!
      const a = new RegExp(`\\b${lang}: "([^"]*)"`).exec(line)?.[1]
      const b = new RegExp(`\\n    ${onAndroid} = "([^"]*)"`).exec(block)?.[1]
      const want = lang === 'fr' ? fr : lang === 'en' ? en : shared ? (JSON.parse(read(`shared/lang/${lang === 'zh' ? 'zh-CN' : lang}.json`)) as Record<string, string>)[en] : a
      // Without a shared text, French and English are held: the other languages keep each phone's own turn of phrase.
      if (!shared && lang !== 'fr' && lang !== 'en') continue
      if (!want || a !== want || b !== want) wrong.push(`${lang} ${en}: iPhone « ${a} », Android « ${b} », expected « ${want} »`)
    }
  }
  expect(wrong).toEqual([])
})

// A text renamed on one side while a language arrives on the other merges without a conflict, and no longer compiles.
test('every language of the Android app has every text, and none that is gone', () => {
  const android = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n/Strings.kt')
  const asked = [.../data class UiStrings\(\n([\s\S]*?)\n\)/.exec(android)![1]!.matchAll(/^ {4}val (\w+): [^=\n]*?(=.*)?$/gm)]
  const needed = asked.filter((m) => !m[2]).map((m) => m[1]!)
  const known = new Set(asked.map((m) => m[1]!))
  expect(needed.length).toBeGreaterThan(100)
  const wrong: string[] = []
  for (const block of android.matchAll(/private val (\w+)Strings = UiStrings\(\n([\s\S]*?)\n\)/g)) {
    const given = new Set([...block[2]!.matchAll(/^ {4}(\w+) = /gm)].map((m) => m[1]!))
    for (const name of needed) if (!given.has(name)) wrong.push(`${block[1]}: no ${name}`)
    for (const name of given) if (!known.has(name)) wrong.push(`${block[1]}: ${name} is gone`)
  }
  expect(wrong).toEqual([])
})

test('every text of the iPhone app is given in every language', () => {
  const ios = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/L10n.swift') + read('clients/ios/App/RooftopApp/Sources/RooftopWidgetShared/WidgetWords.swift')
  const asked = [.../func pick\(([^)]*)\)/.exec(ios)![1]!.matchAll(/(\w+): String/g)].map((m) => m[1]!)
  expect(asked).toContain('zhTw')
  const lines = ios.split('\n').filter((line) => /^\s*(return )?pick\(fr: "/.test(line))
  expect(lines.length).toBeGreaterThan(50)
  // The texts themselves are taken out first: one could hold « es: ».
  expect(lines.filter((line) => { const names = line.replace(/"(\\.|[^"\\])*"/g, ''); return asked.some((lang) => !new RegExp(`\\b${lang}:`).test(names)) })).toEqual([])
})

test('the iPhone widgets write no sentence of their own: their words are in WidgetWords.swift', () => {
  const widgets = read('clients/ios/App/Widgets/RooftopWidgets.swift')
  const written = [...widgets.matchAll(/(?:Text|Label|description|return )\(?"((?:\\.|[^"\\])*)"/g)].map((m) => m[1]!.replace(/\\\((?:[^()]|\([^()]*\))*\)/g, ''))
  expect(written.filter((one) => /[A-Za-z]{2}/.test(one.replaceAll('Rooftop', '')) && !/^[a-z0-9.]+$/.test(one))).toEqual([])
})

// What the home of both phones shows is decided by the same cases, of which each app keeps a copy.
test('both phones keep the shared cases of the home', () => {
  const cases = read('shared/home-feed.cases.json')
  expect(read('clients/android/app/src/test/resources/home-feed.cases.json')).toBe(cases)
  expect(read('clients/ios/App/RooftopApp/Tests/RooftopAppTests/home-feed.cases.json')).toBe(cases)
})
