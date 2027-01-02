import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTranslator } from './translate'

const ask = (text: string, targetLang = 'en'): Request =>
  new Request('https://hub.rooftop.gg/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, targetLang }),
  })

/** 1,000 characters, the longest message the server translates: in English, about 2,500 characters. */
const LONG = '今夜は新しいマップで遊ぶので、みんな早めに来てください。'.repeat(40).slice(0, 1000)
const ENGLISH = [...Array.from({ length: 449 }, (_, i) => `word${i}`), 'goodbye'].join(' ')

/** A model that stops where it is told to, as the real ones do. One word is one token: real ones count more. */
const model = (answer: string, seen: number[] = []) =>
  (async (_: unknown, init?: RequestInit) => {
    const { max_tokens } = JSON.parse(String(init?.body)) as { max_tokens: number }
    seen.push(max_tokens)
    const words = answer.split(' ')
    return Response.json({
      choices: [{
        message: { content: words.slice(0, max_tokens).join(' ') },
        finish_reason: words.length > max_tokens ? 'length' : 'stop',
      }],
    })
  }) as unknown as typeof fetch

const answers = (...list: { content: string; finish_reason?: string | null }[]) => {
  let n = 0
  const fetchImpl = (async () => {
    const { content, ...rest } = list[Math.min(n++, list.length - 1)]!
    await Bun.sleep(15)
    return Response.json({ choices: [{ message: { content }, ...rest }] })
  }) as unknown as typeof fetch
  return { fetchImpl, calls: () => n }
}

describe('a translation is whole, or is not given', () => {
  test('the longest message is translated up to its last word', async () => {
    const tr = openTranslator({ dbPath: ':memory:', apiKey: 'sk-test', fetchImpl: model(ENGLISH) })
    try {
      const res = await tr.handle(ask(LONG), 'ana')
      expect(res.status).toBe(200)
      expect(((await res.json()) as { text: string }).text).toBe(ENGLISH)
    } finally {
      tr.close()
    }
  })

  test('a short message leaves the model no more room than before', async () => {
    const seen: number[] = []
    const tr = openTranslator({ dbPath: ':memory:', apiKey: 'sk-test', fetchImpl: model('hi', seen) })
    try {
      await tr.handle(ask('こんにちは'), 'ana')
      await tr.handle(ask(LONG), 'ana')
      expect(seen).toEqual([320, 2000])
    } finally {
      tr.close()
    }
  })

  test('an answer cut anyway is refused to everyone waiting for it, is not kept, and counts for the day', async () => {
    const { fetchImpl, calls } = answers({ content: 'The beginning of', finish_reason: 'length' }, { content: 'All of it.', finish_reason: 'stop' })
    const tr = openTranslator({ dbPath: ':memory:', apiKey: 'sk-test', userDailyLimit: 2, fetchImpl })
    try {
      // Two people ask at the same moment: one question, and neither is shown the beginning alone.
      const both = await Promise.all([tr.handle(ask(LONG), 'ana'), tr.handle(ask(LONG), 'ben')])
      expect(calls()).toBe(1)
      for (const res of both) {
        expect(res.status).toBe(502)
        expect(await res.json()).toEqual({ error: 'upstream_cut' })
      }
      expect(tr.stats().cachedRows).toBe(0)
      const again = await tr.handle(ask(LONG), 'ana')
      expect(again.status).toBe(200)
      expect(await again.json()).toMatchObject({ text: 'All of it.', cached: false })
      // The cut answer was paid for: giving its place back would let one message spend past the daily limits.
      expect((await tr.handle(ask('another one'), 'ana')).status).toBe(429)
    } finally {
      tr.close()
    }
  })

  test('nothing at all, because the model used its room before the first word, is a cut answer too', async () => {
    const { fetchImpl } = answers({ content: '', finish_reason: 'length' }, { content: '', finish_reason: 'stop' })
    const tr = openTranslator({ dbPath: ':memory:', apiKey: 'sk-test', fetchImpl })
    try {
      expect(await (await tr.handle(ask('やあ'), 'ana')).json()).toEqual({ error: 'upstream_cut' })
      expect(await (await tr.handle(ask('やあ'), 'ana')).json()).toEqual({ error: 'upstream_empty' })
    } finally {
      tr.close()
    }
  })

  test('a local model that does not say why it stopped is still believed', async () => {
    for (const end of [{}, { finish_reason: null }, { finish_reason: 'eos' }]) {
      const tr = openTranslator({ dbPath: ':memory:', apiKey: 'sk-test', fetchImpl: answers({ content: 'Hello', ...end }).fetchImpl })
      try {
        expect((await tr.handle(ask('やあ'), 'ana')).status).toBe(200)
      } finally {
        tr.close()
      }
    }
  })

  test('a long translation kept before, perhaps cut, is asked again; a short one is not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-tr-whole-'))
    const { fetchImpl, calls } = answers({ content: 'All of it.', finish_reason: 'stop' })
    try {
      openTranslator({ dir, apiKey: 'sk-test', fetchImpl }).close()
      const db = new Database(join(dir, 'translate.db'))
      for (const text of [LONG, 'やあ']) {
        const key = createHash('sha256').update(`en\0${text}`).digest('hex')
        db.query('INSERT INTO translations VALUES (?, ?, ?, ?, ?)').run(key, 'en', 'Kept before', 'm', Date.now())
      }
      db.close()
      const tr = openTranslator({ dir, apiKey: 'sk-test', fetchImpl })
      try {
        expect(await (await tr.handle(ask('やあ'), 'ana')).json()).toMatchObject({ text: 'Kept before', cached: true })
        expect(await (await tr.handle(ask(LONG), 'ana')).json()).toMatchObject({ text: 'All of it.', cached: false })
        expect(await (await tr.handle(ask(LONG), 'ben')).json()).toMatchObject({ text: 'All of it.', cached: true })
        expect(calls()).toBe(1)
      } finally {
        tr.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
