import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { openStore } from './store'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

async function person(port: number, name: string, extra: { admin?: string } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const account = await mintLocalPass(port, name, { pair })
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 30) })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
  send({
    t: 'hello',
    protocol: PROTOCOL,
    key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
    signature: Buffer.from(signed).toString('base64url'),
    name,
    ...(account ? { account } : {}),
    ...(extra.admin ? { admin: extra.admin } : {}),
  })
  const welcome = await next('welcome')
  return { socket, next, send, welcome }
}

describe('channel drag-and-drop reorder', () => {
  test('admin reorders text & voice channels, broadcasts live, persists across restart, and preserves create/delete ordering', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-ch-dnd-'))
    const srv = start({ data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    // A server made before categories came with it: its channels stand alone.
    for (const one of srv.store.categories()) srv.store.deleteCategory(one.id)
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')

      // Create text channels News and Accueil, plus extra voice channels Gaming and Chill
      admin.send({ t: 'channel', op: 'create', name: 'News', kind: 'text' })
      await admin.next('channels', (m) => m.channels.some((c) => c.name === 'News' && c.kind === 'text'))
      admin.send({ t: 'channel', op: 'create', name: 'Accueil', kind: 'text' })
      const afterTexts = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Accueil' && c.kind === 'text'))

      const textChs = afterTexts.channels
        .filter((c) => c.kind === 'text' && !afterTexts.channels.some((v) => v.kind === 'voice' && v.name.toLowerCase() === c.name.toLowerCase()))
        .sort((a, b) => a.position - b.position)
      expect(textChs.map((c) => c.name)).toEqual(['général', 'News', 'Accueil'])

      // Reorder text channels: move Accueil above News and general
      const newTextOrder = [textChs[2]!.id, textChs[1]!.id, textChs[0]!.id]
      admin.send({ t: 'channel', op: 'reorder', kind: 'text', ids: newTextOrder })

      const adminTextUpdate = await admin.next('channels', (m) => {
        const ordered = m.channels.filter((c) => newTextOrder.includes(c.id)).sort((a, b) => a.position - b.position)
        return ordered[0]?.name === 'Accueil'
      })
      const memberTextUpdate = await member.next('channels', (m) => {
        const ordered = m.channels.filter((c) => newTextOrder.includes(c.id)).sort((a, b) => a.position - b.position)
        return ordered[0]?.name === 'Accueil'
      })

      expect(adminTextUpdate.channels.filter((c) => newTextOrder.includes(c.id)).sort((a, b) => a.position - b.position).map((c) => c.name)).toEqual(['Accueil', 'News', 'général'])
      expect(memberTextUpdate.channels.filter((c) => newTextOrder.includes(c.id)).sort((a, b) => a.position - b.position).map((c) => c.name)).toEqual(['Accueil', 'News', 'général'])

      // Create voice channels Gaming and Chill and reorder voice channels
      admin.send({ t: 'channel', op: 'create', name: 'Gaming', kind: 'voice' })
      await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Gaming' && c.kind === 'voice'))
      admin.send({ t: 'channel', op: 'create', name: 'Chill', kind: 'voice' })
      const afterVoices = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Chill' && c.kind === 'voice'))

      const voiceChs = afterVoices.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position)
      expect(voiceChs.map((c) => c.name)).toEqual(['Vocal général', 'Gaming', 'Chill'])

      const newVoiceOrder = [voiceChs[2]!.id, voiceChs[0]!.id, voiceChs[1]!.id]
      admin.send({ t: 'channel', op: 'reorder', kind: 'voice', ids: newVoiceOrder })
      const memberVoiceUpdate = await member.next('channels', (m) => {
        const ordered = m.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position)
        return ordered[0]?.name === 'Chill'
      })
      expect(memberVoiceUpdate.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position).map((c) => c.name)).toEqual(['Chill', 'Vocal général', 'Gaming'])

      // Creating a new text channel after reorder appends cleanly at the end
      admin.send({ t: 'channel', op: 'create', name: 'Off-topic', kind: 'text' })
      const afterNewText = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Off-topic' && c.kind === 'text'))
      const standaloneAfterNew = afterNewText.channels
        .filter((c) => c.kind === 'text' && !afterNewText.channels.some((v) => v.kind === 'voice' && v.name.toLowerCase() === c.name.toLowerCase()))
        .sort((a, b) => a.position - b.position)
      expect(standaloneAfterNew.map((c) => c.name)).toEqual(['Accueil', 'News', 'général', 'Off-topic'])

      // Deleting a channel preserves relative order of remaining channels
      const newsId = standaloneAfterNew.find((c) => c.name === 'News')!.id
      admin.send({ t: 'channel', op: 'delete', id: newsId })
      const afterDelete = await admin.next('channels', (m) => !m.channels.some((c) => c.id === newsId))
      const standaloneAfterDelete = afterDelete.channels
        .filter((c) => c.kind === 'text' && !afterDelete.channels.some((v) => v.kind === 'voice' && v.name.toLowerCase() === c.name.toLowerCase()))
        .sort((a, b) => a.position - b.position)
      expect(standaloneAfterDelete.map((c) => c.name)).toEqual(['Accueil', 'général', 'Off-topic'])

      admin.socket.close()
      member.socket.close()
      await srv.stop()

      // Restart server on same DB and verify order persisted
      const srv2 = start({ data: dir, port: 0, quiet: true })
      try {
        const persistedTexts = srv2.store.channels()
          .filter((c) => c.kind === 'text' && !srv2.store.channels().some((v) => v.kind === 'voice' && v.name.toLowerCase() === c.name.toLowerCase()))
          .map((c) => c.name)
        const persistedVoices = srv2.store.channels().filter((c) => c.kind === 'voice').map((c) => c.name)
        expect(persistedTexts).toEqual(['Accueil', 'général', 'Off-topic'])
        expect(persistedVoices).toEqual(['Chill', 'Vocal général', 'Gaming'])
      } finally {
        await srv2.stop()
      }
    } finally {
      try { await srv.stop() } catch {}
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('non-admin cannot reorder and invalid payloads are rejected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-ch-dnd-perm-'))
    const srv = start({ data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')

      const chs = admin.welcome.channels
      const textId = chs.find((c) => c.kind === 'text')!.id
      const voiceId = chs.find((c) => c.kind === 'voice')!.id

      // Non-admin rejected with forbidden
      member.send({ t: 'channel', op: 'reorder', kind: 'text', ids: [textId] })
      const forbidden = await member.next('error')
      expect(forbidden.code).toBe('forbidden')

      // Empty ids rejected with bad
      admin.send({ t: 'channel', op: 'reorder', kind: 'text', ids: [] })
      expect((await admin.next('error')).code).toBe('bad')

      // Mismatched kind rejected with bad
      admin.send({ t: 'channel', op: 'reorder', kind: 'text', ids: [voiceId] })
      expect((await admin.next('error')).code).toBe('bad')

      // Duplicate ids rejected with bad
      admin.send({ t: 'channel', op: 'reorder', kind: 'text', ids: [textId, textId] })
      expect((await admin.next('error')).code).toBe('bad')

      // Unknown id rejected with bad
      admin.send({ t: 'channel', op: 'reorder', kind: 'text', ids: ['does-not-exist'] })
      expect((await admin.next('error')).code).toBe('bad')

      admin.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('shared hub keeps permanent Lobby pinned first when voice channels are reordered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-ch-dnd-hub-'))
    const srv = start({ data: dir, port: 0, open: true, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    for (const ch of srv.store.channels()) srv.store.renameChannel(ch.id, 'Lobby')
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      admin.send({ t: 'channel', op: 'create', name: 'Alpha', kind: 'voice', ephemeral: false })
      await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Alpha' && c.kind === 'voice'))
      admin.send({ t: 'channel', op: 'create', name: 'Beta', kind: 'voice', ephemeral: false })
      const after = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Beta' && c.kind === 'voice'))

      const voices = after.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position)
      const lobby = voices.find((c) => c.name === 'Lobby')!
      const alpha = voices.find((c) => c.name === 'Alpha')!
      const beta = voices.find((c) => c.name === 'Beta')!

      // Attempt to put Beta before Lobby — Lobby must stay pinned first, Beta moves above Alpha
      admin.send({ t: 'channel', op: 'reorder', kind: 'voice', ids: [beta.id, lobby.id, alpha.id] })
      const updated = await admin.next('channels', (m) => {
        const v = m.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position)
        return v[1]?.id === beta.id
      })
      const names = updated.channels.filter((c) => c.kind === 'voice').sort((a, b) => a.position - b.position).map((c) => c.name)
      expect(names).toEqual(['Lobby', 'Beta', 'Alpha'])

      admin.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

test('an order names some rows first and keeps the others behind; an unknown, repeated or empty one changes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-order-'))
  const store = openStore(dir)
  try {
    for (const one of store.channels()) store.deleteChannel(one.id)
    for (const one of store.categories()) store.deleteCategory(one.id)
    const at = (names: string[], kind: 'text' | 'voice'): string[] => names.map((name) => store.createChannel(name, kind).id)
    const [v1, v2] = at(['V1', 'V2'], 'voice')
    const [a, b, c] = at(['A', 'B', 'C'], 'text')
    const shown = (): string[] => [...store.channels()].sort((x, y) => x.position - y.position).map((x) => x.name)
    expect(store.reorderChannels('all', [v2!, a!])).toBe(true)
    expect(shown()).toEqual(['V2', 'A', 'V1', 'B', 'C'])
    // One kind alone: it moves within its own places.
    expect(store.reorderChannels('text', [c!])).toBe(true)
    expect(shown()).toEqual(['V2', 'C', 'V1', 'A', 'B'])
    for (const kind of ['all', 'text'] as const) {
      for (const ids of [[], ['nope'], [a!, b!, a!], [1 as unknown as string]]) expect(store.reorderChannels(kind, ids)).toBe(false)
    }
    expect(store.reorderChannels('text', [v1!])).toBe(false)
    expect(shown()).toEqual(['V2', 'C', 'V1', 'A', 'B'])

    const groups = ['G1', 'G2', 'G3'].map((name) => store.createCategory(name).id)
    const listed = (): string[] => store.categories().map((x) => x.name)
    expect(store.reorderCategories([groups[2]!])).toBe(true)
    expect(listed()).toEqual(['G3', 'G1', 'G2'])
    for (const ids of [[], ['nope'], [groups[0]!, groups[0]!]]) expect(store.reorderCategories(ids)).toBe(false)
    expect(listed()).toEqual(['G3', 'G1', 'G2'])
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
