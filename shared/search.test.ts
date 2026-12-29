import { describe, expect, test } from 'bun:test'
import {
  applySearchSuggestion, buildSearchMeta, dateSpan, formatFilterValue, ftsMatch, matchesSearchWord,
  parseSearch, parseSearchTerms, searchAsks, searchAutocompleteContext, searchHits,
} from './search'

describe('a search, read', () => {
  test('an exact phrase from someone, in French and in English', () => {
    expect(parseSearch('"pierre de foyer" de:Liam')).toEqual({ words: ['pierre de foyer'], from: 'Liam' })
    expect(parseSearch('"pierre de foyer" from:Liam')).toEqual({ words: ['pierre de foyer'], from: 'Liam' })
    expect(parseSearch('« pierre de foyer » DE:@Liam')).toEqual({ words: ['pierre de foyer'], from: 'Liam' })
  })
  test('a name with a space, a room, what it holds', () => {
    expect(parseSearch('de:"Jean Pierre" dans:#Lobby avec:fichier raid')).toEqual({ words: ['raid'], from: 'Jean Pierre', in: 'Lobby', has: 'file' })
    expect(parseSearch('in:Lobby has:link')).toEqual({ words: [], in: 'Lobby', has: 'link' })
    expect(parseSearch('avec:photo').has).toBe('image')
    expect(parseSearch('has:video').has).toBe('video')
    expect(parseSearch('avec:vidéo').has).toBe('video')
    expect(parseSearch('avec:video').has).toBe('video')
    expect(parseSearch('has:audio').has).toBe('audio')
    expect(parseSearch('avec:audio').has).toBe('audio')
    expect(parseSearch('has:embed').has).toBe('embed')
    expect(parseSearch('avec:embed').has).toBe('embed')
  })
  test('mentions and pinned filters in French and English', () => {
    expect(parseSearch('mentions:Liam')).toEqual({ words: [], mentions: 'Liam' })
    expect(parseSearch('mentions:@Liam raid')).toEqual({ words: ['raid'], mentions: 'Liam' })
    expect(parseSearch('mentionne:"Jean Pierre"')).toEqual({ words: [], mentions: 'Jean Pierre' })
    expect(parseSearch('pinned:true')).toEqual({ words: [], pinned: true })
    expect(parseSearch('pinned:false')).toEqual({ words: [], pinned: false })
    expect(parseSearch('épinglé:oui')).toEqual({ words: [], pinned: true })
    expect(parseSearch('epingle:oui')).toEqual({ words: [], pinned: true })
    expect(parseSearch('épinglé:non')).toEqual({ words: [], pinned: false })
    expect(parseSearch('epingle:non')).toEqual({ words: [], pinned: false })
    expect(parseSearch('pinned:maybe').words).toEqual(['pinned:maybe'])
    expect(searchAsks(parseSearch('mentions:Liam'))).toBe(true)
    expect(searchAsks(parseSearch('pinned:true'))).toBe(true)
    expect(searchAsks(parseSearch('pinned:false'))).toBe(true)
    expect(searchAsks(parseSearch('avec:vidéo'))).toBe(true)
  })
  test('dates: before, after, during a day, a month, a year', () => {
    const day = dateSpan('2026-12-10')!
    expect(day).toEqual(dateSpan('10/12/2026')!)
    expect(day.to - day.from).toBeGreaterThan(22 * 3600_000)
    expect(parseSearch('avant:2026-12-10')).toEqual({ words: [], until: day.from })
    expect(parseSearch('après:2026-12-10')).toEqual({ words: [], since: day.to })
    expect(parseSearch('after:10/12/2026')).toEqual({ words: [], since: day.to })
    expect(parseSearch('pendant:2026-12')).toEqual({ words: [], since: new Date(2026, 11, 1).getTime(), until: new Date(2027, 0, 1).getTime() })
    expect(parseSearch('during:2026').since).toBe(new Date(2026, 0, 1).getTime())
    expect(dateSpan('2026-02-30')).toBeNull()
  })
  test('what is no filter stays words', () => {
    expect(parseSearch('rdv 12:30 https://exemple.fr avant:demain').words).toEqual(['rdv', '12:30', 'https://exemple.fr', 'avant:demain'])
    expect(parseSearch('avec:sondage').words).toEqual(['avec:sondage'])
    expect(searchAsks(parseSearch('   '))).toBe(false)
    expect(searchAsks(parseSearch('de:Liam'))).toBe(true)
  })
})

describe('search autocomplete context', () => {
  test('detects empty, member, channel, has, and pinned triggers', () => {
    expect(searchAutocompleteContext('')).toEqual({ kind: 'empty', replaceStart: 0, replaceEnd: 0 })
    expect(searchAutocompleteContext('   ')).toEqual({ kind: 'empty', replaceStart: 0, replaceEnd: 3 })
    expect(searchAutocompleteContext('de:')).toEqual({ kind: 'member', key: 'de', query: '', replaceStart: 0, replaceEnd: 3 })
    expect(searchAutocompleteContext('raid from:@Ze')).toEqual({ kind: 'member', key: 'from', query: 'Ze', replaceStart: 5, replaceEnd: 13 })
    expect(searchAutocompleteContext('mentionne:Al')).toEqual({ kind: 'member', key: 'mentionne', query: 'Al', replaceStart: 0, replaceEnd: 12 })
    expect(searchAutocompleteContext('dans:#Lob')).toEqual({ kind: 'channel', key: 'dans', query: 'Lob', replaceStart: 0, replaceEnd: 9 })
    expect(searchAutocompleteContext('in:gen')).toEqual({ kind: 'channel', key: 'in', query: 'gen', replaceStart: 0, replaceEnd: 6 })
    expect(searchAutocompleteContext('avec:vid')).toEqual({ kind: 'has', key: 'avec', query: 'vid', replaceStart: 0, replaceEnd: 8 })
    expect(searchAutocompleteContext('has:')).toEqual({ kind: 'has', key: 'has', query: '', replaceStart: 0, replaceEnd: 4 })
    expect(searchAutocompleteContext('épinglé:')).toEqual({ kind: 'pinned', key: 'épinglé', query: '', replaceStart: 0, replaceEnd: 8 })
    expect(searchAutocompleteContext('just words')).toBeNull()
  })

  test('applies suggestion cleanly with quoting and spacing', () => {
    expect(formatFilterValue('Liam')).toBe('Liam')
    expect(formatFilterValue('Jean Pierre')).toBe('"Jean Pierre"')
    const ctx = searchAutocompleteContext('raid de:Je')!
    expect(applySearchSuggestion('raid de:Je', ctx.replaceStart, ctx.replaceEnd, `de:${formatFilterValue('Jean Pierre')}`)).toEqual({
      value: 'raid de:"Jean Pierre" ',
      cursor: 22,
    })
    // Prefix ending with `:` keeps cursor glued so member/channel dropdown opens immediately.
    expect(applySearchSuggestion('', 0, 0, 'de:')).toEqual({ value: 'de:', cursor: 3 })
  })
})

describe('the words lit up', () => {
  test('whole words only, case and accents aside', () => {
    const text = 'Le gutter, pas le gut. GUT ! Élève et eleve.'
    expect(searchHits(text, ['gut']).map((h) => text.slice(h.start, h.end))).toEqual(['gut', 'GUT'])
    expect(searchHits(text, ['élève']).map((h) => text.slice(h.start, h.end))).toEqual(['Élève', 'eleve'])
  })
  test('a phrase in its order', () => {
    const text = 'Ma pierre de foyer, et foyer de pierre.'
    expect(searchHits(text, ['pierre de foyer']).map((h) => text.slice(h.start, h.end))).toEqual(['pierre de foyer'])
  })
  test('prefix, filename, and camelCase highlighting + ftsMatch & buildSearchMeta', () => {
    expect(parseSearchTerms('doc "gut" roadmap_v2.pdf')).toEqual({
      query: { words: ['doc', 'gut', 'roadmap_v2.pdf'] },
      exact: [false, true, false],
    })
    expect(ftsMatch(['doc', 'gut', 'roadmap_v2.pdf'], [false, true, false])).toBe('"doc"* "gut" "roadmap"* "v2"* "pdf"*')
    expect(ftsMatch(['---', '!!!'], [false, false])).toBe('')
    const meta = buildSearchMeta(
      [{ name: 'mon_doc_v2.pdf', alt: 'Schéma architecture' }, { name: 'myRoadmap.md' }],
      [{ title: 'Guide contribution', description: 'Contrat_2026' }],
    )
    expect(matchesSearchWord(meta, 'doc')).toBe(true)
    expect(matchesSearchWord(meta, 'roadmap')).toBe(true)
    expect(matchesSearchWord(meta, 'schema')).toBe(true)
    expect(matchesSearchWord(meta, 'contrat')).toBe(true)
    expect(matchesSearchWord('Le gutter est bouché', 'gut', true)).toBe(false)
    expect(matchesSearchWord('Le gutter est bouché', 'gut', false)).toBe(true)
    const fname = 'mon_doc_v2.pdf et myDoc.md et documentation'
    expect(searchHits(fname, ['doc'], { prefix: true }).map((h) => fname.slice(h.start, h.end))).toEqual(['doc', 'Doc', 'doc'])
  })
})
