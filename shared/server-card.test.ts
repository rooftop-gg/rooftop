import { expect, test } from 'bun:test'

/** No half of an emoji left alone: what the desktop app's JSON refuses. */
const whole = (text: string): boolean => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)
import { cleanAbout, cleanRules, cleanSite, cutText, RULE_MAX } from './protocol'
import { rulesAction, rulesDue, rulesReadKey, rulesStamp, siteParts } from './server-card'

test('a site reads as its host whole, in punycode when it is not plain letters, then the rest', () => {
  expect(siteParts('https://rooftop.gg')).toEqual({ href: 'https://rooftop.gg/', host: 'rooftop.gg', rest: '' })
  expect(siteParts('https://www.Rooftop.gg/guilde/')).toMatchObject({ host: 'rooftop.gg', rest: '/guilde' })
  // A look-alike host shows as what it is.
  expect(siteParts('https://аpple.com/')).toMatchObject({ host: 'xn--pple-43d.com', rest: '' })
  // Not a site the server keeps: no link at all.
  expect(siteParts('https://paypal.com@evil.example')).toBeNull()
  expect(siteParts('javascript:alert(1)')).toBeNull()
  expect(siteParts(undefined)).toBeNull()
})

test('a site is https:// and a host, kept in one canonical form, the same everywhere', () => {
  expect(cleanSite('')).toBe('')
  expect(cleanSite('rooftop.gg')).toBe('https://rooftop.gg/')
  expect(cleanSite(' HTTPS://Rooftop.GG./guilde ')).toBe('https://rooftop.gg/guilde')
  expect(cleanSite('rooftop.gg:8443/x')).toBe('https://rooftop.gg:8443/x')
  expect(cleanSite('café.fr')).toBe('https://xn--caf-dma.fr/')
  for (const bad of ['http://rooftop.gg', 'https:example.org', 'javascript:alert(1)', 'mailto:a@b.fr', 'https://user@rooftop.gg', 'paypal.com@evil.example', 'https://user:pw@rooftop.gg', 'localhost', 'pas une adresse', 'https://.gg', 'https://a..gg', 'ftp://rooftop.gg', 'rooftop.gg..']) {
    expect(cleanSite(bad)).toBeNull()
  }
})

test('a rule or a sentence is cut between two characters, never through an emoji', () => {
  const family = '👨‍👩‍👧'
  const rule = `${'a'.repeat(RULE_MAX - 2)}${family}`
  const [cut] = cleanRules([rule])
  expect(cut).toBe('a'.repeat(RULE_MAX - 2))
  expect(whole(cut!)).toBe(true)
  expect(cutText(`${'a'.repeat(9)}😀`, 10)).toBe('a'.repeat(9))
  // A half already kept is mended, wherever it sits.
  expect(cleanRules(['ok \uD83D', '\uDE00 ok'])).toEqual(['ok \uFFFD', '\uFFFD ok'])
  expect(whole(cleanAbout(`${'b'.repeat(139)}😀`))).toBe(true)
  expect(JSON.stringify(cleanRules([`${'x'.repeat(199)}😀`]))).not.toContain('\\ud83d')
})

test('the rules are shown once, again when they change, never to whoever wrote them', () => {
  const rules = ['Respecte les gens', 'Pas de pub']
  expect(rulesDue(undefined, '', false)).toBe(false)
  expect(rulesDue([], '', false)).toBe(false)
  expect(rulesDue(rules, '', false)).toBe(true)
  expect(rulesDue(rules, rulesStamp(rules), false)).toBe(false)
  expect(rulesDue([...rules, 'Le vocal, c\'est pour parler'], rulesStamp(rules), false)).toBe(true)
  expect(rulesDue(rules, '', true)).toBe(false)
  // The same words split differently are other rules.
  expect(rulesStamp(['a b', 'c'])).not.toBe(rulesStamp(['a', 'b c']))
  // The desktop app counts the same (clients/desktop/src/ui/server_card.rs).
  expect(rulesStamp(['Respecte les gens', 'Pas de pub'])).toBe('8e3082cf')
})

test('rules read are kept for a server and whoever is signed in there, not for the device', () => {
  expect(rulesReadKey('https://Squad.rooftop.gg/', 'm-lea')).toBe('https://squad.rooftop.gg|m-lea')
  expect(rulesReadKey('https://squad.rooftop.gg', 'm-lea')).not.toBe(rulesReadKey('https://squad.rooftop.gg', 'm-ben'))
  expect(rulesReadKey('https://squad.rooftop.gg', 'm-lea')).not.toBe(rulesReadKey('https://wow.rooftop.gg', 'm-lea'))
})

test('a rule or a sentence cut at its limit loses its last space, so the server says back exactly what it kept', () => {
  const rule = `${'a'.repeat(RULE_MAX - 1)} b`
  expect(cleanRules([rule])).toEqual(['a'.repeat(RULE_MAX - 1)])
  expect(cleanRules(cleanRules([rule]))).toEqual(cleanRules([rule]))
  const about = `${'c'.repeat(139)} d`
  expect(cleanAbout(about)).toBe('c'.repeat(139))
  expect(cleanAbout(cleanAbout(about))).toBe(cleanAbout(about))
})

test('rules that change while their window is open are shown as they are now, then read as such', () => {
  const before = ['Respecte les gens']
  const after = ['Respecte les gens', 'Pas de pub']
  expect(rulesAction(null, before, '', false)).toBe('open')
  expect(rulesAction(rulesStamp(before), before, '', false)).toBe('none')
  expect(rulesAction(rulesStamp(before), after, '', false)).toBe('update')
  expect(rulesAction(rulesStamp(before), [], '', false)).toBe('close')
  expect(rulesAction(null, after, rulesStamp(after), false)).toBe('none')
})
