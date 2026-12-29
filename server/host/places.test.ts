// The index of places: the directory and the loops read it, and never open a place nobody is in.
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { host } from './places.test-kit'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-places-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('300 places made, then the server starts again: listing them opens none', () => {
  const dir = folder()
  const first = host(dir)
  for (let i = 0; i < 300; i += 1) {
    const made = first.hosting.create(`Place ${i}`, `10.0.${i >> 8}.${i & 255}`, (name) => `https://${name}.places.test`)
    expect('address' in made).toBe(true)
  }
  first.hosting.stop()
  const again = host(dir)
  expect(again.opens()).toBe(0)
  const listed = again.hosting.listed()
  expect(listed).toHaveLength(300)
  expect(listed.find((one) => one.name === 'place-7')?.card.called).toBe('Place 7')
  expect(listed.every((one) => one.live === null)).toBe(true)
  expect(again.opens()).toBe(0)
  again.hosting.stop()
})

test('a place made before the index existed, or left open by a crash, is read once at start', () => {
  const dir = folder()
  mkdirSync(join(dir, 'old-one'))
  writeFileSync(join(dir, 'old-one', 'rooftop.db'), '')
  // Run the first host in a real subprocess so the simulated crash releases all OS handles.
  const crash = Bun.spawnSync({
    cmd: [process.execPath, '-e', `
      import { host } from ${JSON.stringify(new URL('./places.test-kit.ts', import.meta.url).href)}
      const first = host(${JSON.stringify(dir)})
      if (first.opens() !== 1 || first.hosting.listed().map(one => one.name).join(',') !== 'old-one' || !first.hosting.at('old-one.places.test')) throw new Error('did not restore the old place')
      process.exit(0)
    `],
    stdout: 'pipe', stderr: 'pipe', timeout: 5000,
  })
  expect(crash.exitCode, crash.stderr.toString()).toBe(0)
  const crashed = host(dir)
  expect(crashed.opens()).toBe(1)
  crashed.hosting.stop()
  const last = host(dir)
  expect(last.opens()).toBe(0)
  last.hosting.stop()
  expect(() => rmSync(dir, { recursive: true, force: true })).not.toThrow()
})

test('the places of one account among 300: only its two are opened to reach it', () => {
  const dir = folder()
  const first = host(dir)
  for (let i = 0; i < 300; i += 1) first.hosting.create(`Place ${i}`, `10.1.${i >> 8}.${i & 255}`, (name) => `https://${name}.places.test`)
  for (const name of ['place-12', 'place-250']) first.hosting.at(`${name}.places.test`)!.accounts.push('a-lea')
  first.hosting.stop()
  const again = host(dir)
  expect(again.hosting.closedMembers().map((one) => one.space).sort()).toEqual(['place-12', 'place-250'])
  const reached = again.hosting.withAccount('a-lea')
  expect(again.opens()).toBe(2)
  expect(reached.map((place) => place.name).sort()).toEqual(['place-12', 'place-250'])
  expect(again.hosting.closedMembers()).toEqual([])
  again.hosting.stop()
})

test('per-account owned server cap persists across restarts and frees slots on remove', () => {
  const dir = folder()
  const first = host(dir, { most: 50, mostPerAccount: 3 })
  for (let i = 1; i <= 3; i += 1) {
    const made = first.hosting.create(`Mine ${i}`, 'a-owner', (name) => `https://${name}.places.test`, { owner: 'a-owner' })
    expect('address' in made).toBe(true)
  }
  expect(first.hosting.ownedCount('a-owner')).toBe(3)
  expect(first.hosting.create('Mine 4', 'a-owner', (name) => `https://${name}.places.test`, { owner: 'a-owner' })).toEqual({ error: 'limit', max: 3 })
  first.hosting.stop()

  // Restart: cap still holds from index.db without reopening any place.
  const again = host(dir, { most: 50, mostPerAccount: 3 })
  expect(again.opens()).toBe(0)
  expect(again.hosting.ownedCount('a-owner')).toBe(3)
  expect(again.hosting.create('Mine 4', 'a-owner', (name) => `https://${name}.places.test`, { owner: 'a-owner' })).toEqual({ error: 'limit', max: 3 })
  // Removing one frees the slot immediately.
  again.hosting.remove('mine-1')
  expect(again.hosting.ownedCount('a-owner')).toBe(2)
  expect('address' in again.hosting.create('Mine 4', 'a-owner', (name) => `https://${name}.places.test`, { owner: 'a-owner' })).toBe(true)
  again.hosting.stop()
})
