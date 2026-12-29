import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The types cannot say it: a part that takes a value when it opens must be opened after that value is there,
// or it keeps « nothing » for good (the morning numbers would say nobody came, every day).
test('a part of the server is opened once what it takes is there', () => {
  const read = (name: string): string => readFileSync(join(import.meta.dir, `${name}.ts`), 'utf8')
  const start = read('start')
  const files = new Map([...start.matchAll(/^import \{ (\w+) \} from '\.\/(\w+)'$/gm)].map(([, name, file]) => [name!, file!]))
  const first = /const host = \{([^}]*)\} as Host/.exec(start)![1]!.split(',').map((name) => name.trim())
  const early: string[] = []
  let opened = 0
  for (const [name, file] of files) {
    const at = start.search(new RegExp(`\\b${name}\\(host\\b`))
    if (at < 0) continue
    opened++
    const there = new Set([...first, ...[...start.slice(0, at).matchAll(/\bhost\.(\w+) = /g)].map(([, value]) => value!)])
    // The one written on the same line is what this part gives: it is not there yet.
    const gives = /host\.(\w+) = [^\n]*$/.exec(start.slice(0, at))?.[1]
    if (gives) there.delete(gives)
    const sources = [file, ...(file === 'listen' ? ['front/front', 'front/catchup', 'front/places', 'front/telemetry', 'front/words'] : [])]
    for (const source of sources) {
      const taken = /const \{([^}]*)\} = host$/m.exec(read(source))?.[1]?.split(',').map((value) => value.trim()).filter(Boolean) ?? []
      for (const value of taken) if (!there.has(value)) early.push(`${source} takes ${value}`)
    }
  }
  expect(early).toEqual([])
  expect(opened).toBeGreaterThan(8)
})
