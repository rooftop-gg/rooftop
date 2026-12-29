/** docs/calls.md names, for each failure of the calls, the test that keeps it away. A test renamed or deleted says so here. */
import { expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CALL_TESTS } from '../tools/call-tests'

const ROOT = join(import.meta.dir, '..')
const rows = readFileSync(join(ROOT, 'docs/calls.md'), 'utf8').split('\n')
  .filter((line) => line.startsWith('| ') && !/^\| (What people lived|---)/.test(line))
  .map((line) => line.slice(2, -2).split(' | '))
const guards = rows.flatMap(([what, , , kept]) => [...(kept ?? '').matchAll(/`([^`]+)`(?: › (.+?))?(?=; `|$)/g)].map((m) => ({ what: what!, file: m[1]!, name: m[2] })))

test('each failure of the calls names what keeps it away', () => {
  expect(rows.length).toBeGreaterThan(30)
  expect(rows.filter((row) => row.length !== 4 || !row[3]!.startsWith('`')).map((row) => row[0])).toEqual([])
})

test('each test named still exists', () => {
  const missing = guards.filter(({ file, name }) => {
    if (!existsSync(join(ROOT, file))) return true
    return name !== undefined && !readFileSync(join(ROOT, file), 'utf8').includes(name)
  })
  expect(missing).toEqual([])
})

test('each browser test named is run when the calls change', () => {
  const named = guards.map((guard) => guard.file).filter((file) => file.endsWith('.mjs'))
  expect(named.filter((file) => !CALL_TESTS.includes(file.slice('tests/'.length, -'.mjs'.length)))).toEqual([])
  expect(CALL_TESTS.filter((name) => !existsSync(join(ROOT, 'tests', `${name}.mjs`)))).toEqual([])
})
