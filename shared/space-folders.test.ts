/** The same cases as the desktop app's (clients/desktop/crates/rooftop-core/src/store/space_folders.rs), read from one file. */
import { expect, test } from 'bun:test'
import cases from './space-folders.cases.json'
import {
  type SpaceDrop, type SpaceFolder, type SpaceRailItem, type SpaceRef,
  keepHiddenSpaces, moveInSpaceRail, newSpaceFolder, outOfSpaceFolder, readSpaceFolders, spaceDropAt, spaceFolderShows, spaceLayout, spaceRail, spaceRailSlugs, spaceSync, ungroupSpaces,
} from './space-folders'

const words = (s: string): string[] => s.split(' ').filter(Boolean)
const read = (s: string): SpaceRailItem[] => [...s.matchAll(/\[(\w+): ([^\]]*)\]|\S+/g)]
  .map((m) => (m[1] ? { id: m[1], name: '', color: '', slugs: words(m[2]!) } : m[0]))
const write = (items: SpaceRailItem[] | null): string | null =>
  items && items.map((one) => (typeof one === 'string' ? one : `[${one.id}: ${one.slugs.join(' ')}]`)).join(' ')
const ref = (s: string): SpaceRef => (s.startsWith('#') ? { folder: s.slice(1) } : { slug: s })

for (const c of cases.rail) test(`rail: ${c.about}`, () => {
  const items = spaceRail(words(c.slugs), words(c.order), read(c.folders) as SpaceFolder[])
  expect(write(items)).toBe(c.out)
  // Kept and read again, the column is the same.
  const { order, folders } = spaceLayout(items)
  expect(spaceRail(spaceRailSlugs(items), order, readSpaceFolders(JSON.parse(JSON.stringify(folders))))).toEqual(items)
})
for (const c of cases.move) test(`move: ${c.about}`, () => {
  const before = read(c.rail)
  expect(write(moveInSpaceRail(before, ref(c.drag), c.target === 'end' ? null : ref(c.target), c.where as SpaceDrop, 'new'))).toBe(c.out)
  expect(write(before)).toBe(c.rail)
})
for (const c of cases.out) test(`out: ${c.about}`, () => expect(write(outOfSpaceFolder(read(c.rail), c.slug))).toBe(c.out))
for (const c of cases.new) test(`new: ${c.about}`, () => expect(write(newSpaceFolder(read(c.rail), c.slug, 'new'))).toBe(c.out))
for (const c of cases.ungroup) test(`ungroup: ${c.about}`, () => expect(write(ungroupSpaces(read(c.rail), c.id))).toBe(c.out))
for (const c of cases.drop) test(`drop: ${c.about}`, () => {
  expect(spaceDropAt(read(c.rail), ref(c.drag), ref(c.target), c.down, c.open)).toBe(c.out as SpaceDrop | null)
})
for (const c of cases.shows) test(`shows: ${c.about}`, () => {
  const { about: _, name, servers, ...out } = c
  const shown = spaceFolderShows(name, servers.map((one) => ({ mentions: 0, unread: false, mine: false, live: 0, ...one })))
  expect({ ...shown, lines: shown.lines.map((one) => one.name) }).toEqual(out as typeof out & { voice: typeof shown.voice })
})
for (const c of cases.hidden) test(`hidden: ${c.about}`, () => {
  expect(write(keepHiddenSpaces(read(c.rail), words(c.order), read(c.folders) as SpaceFolder[]))).toBe(c.out)
})
for (const c of cases.sync) test(`sync: ${c.about}`, () => {
  expect(spaceSync(c.own, c.at, c.ordered, c.welcome, c.order, c.folders)).toBe(c.out as ReturnType<typeof spaceSync>)
})

test('what is kept badly is not a folder, and a bad colour or a long name is put right', () => {
  expect(readSpaceFolders(null)).toEqual([])
  expect(readSpaceFolders([null, 3, { id: '', slugs: [] }, { id: 'k' }, { id: 'k', slugs: ['a', 1, ''], color: 'red', name: ` ${'x'.repeat(40)}` }]))
    .toEqual([{ id: 'k', name: 'x'.repeat(32), color: '', slugs: ['a'] }])
})
