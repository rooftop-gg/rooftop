import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../host/start'
import { openStore, SEED_WORDS } from './store'

describe('a new server', () => {
  for (const lang of ['fr', 'en'] as const) {
    test(`starts with « text » and « voice » categories holding its first channels, owned by the server (${lang})`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'rooftop-seed-'))
      const store = openStore(dir)
      try {
        store.seedIn(lang)
        const words = SEED_WORDS[lang]
        const cats = store.categories()
        expect(cats.map((one) => one.name)).toEqual([words.textCategory, words.voiceCategory])
        expect(store.channels().map((one) => ({ name: one.name, kind: one.kind, categoryId: one.categoryId, owner: one.owner }))).toEqual([
          { name: words.text, kind: 'text', categoryId: cats[0]!.id, owner: undefined },
          { name: words.voice, kind: 'voice', categoryId: cats[1]!.id, owner: undefined },
        ])
      } finally {
        store.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }

  test('an old server is left as it is: no categories come to it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-seed-'))
    let store = openStore(dir)
    try {
      for (const one of store.categories()) store.deleteCategory(one.id)
      store.renameChannel(store.channels()[0]!.id, 'general')
      store.close()
      store = openStore(dir)
      expect(store.categories()).toEqual([])
      expect(store.channels().map((one) => one.name)).toEqual(['general', SEED_WORDS.fr.voice])
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the place everyone shares starts as it always did: « general » and « Lounge », no categories', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-seed-'))
    const srv = start({ data: dir, port: 0, open: true, media: false, quiet: true })
    try {
      expect(srv.store.categories()).toEqual([])
      // A voice room's own text, tied to it by id, is part of it, not another channel.
      const all = srv.store.channels()
      const roomTexts = new Set(all.map((one) => one.textId))
      expect(all.filter((one) => !roomTexts.has(one.id)).map((one) => [one.kind, one.name])).toEqual([['text', 'general'], ['voice', 'Lounge']])
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('in every language, the first text is its own channel, never the voice room\'s chat', () => {
  for (const words of Object.values(SEED_WORDS)) expect(words.text.trim().toLowerCase()).not.toBe(words.voice.trim().toLowerCase())
})
