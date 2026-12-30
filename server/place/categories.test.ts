import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'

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

describe('channel categories & cloning', () => {
  test('category CRUD, reorder, channel assignment, safe delete without losing channels, and persistence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-cats-'))
    const srv = start({ data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    // A server made before categories came with it: its channels stand alone.
    for (const one of srv.store.categories()) srv.store.deleteCategory(one.id)
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')

      // Initially empty categories and existing channels uncategorized
      expect(admin.welcome.categories).toEqual([])
      expect(admin.welcome.channels.every((c) => c.categoryId === undefined)).toBe(true)

      // Create two categories
      admin.send({ t: 'category', op: 'create', name: 'Infos' })
      const afterCat1 = await member.next('categories', (m) => m.categories.some((c) => c.name === 'Infos'))
      const infosId = afterCat1.categories.find((c) => c.name === 'Infos')!.id

      admin.send({ t: 'category', op: 'create', name: 'Gaming' })
      const afterCat2 = await member.next('categories', (m) => m.categories.length === 2)
      const gamingId = afterCat2.categories.find((c) => c.name === 'Gaming')!.id
      expect(afterCat2.categories.map((c) => c.name)).toEqual(['Infos', 'Gaming'])

      // Rename category
      admin.send({ t: 'category', op: 'rename', id: infosId, name: 'Annonces' })
      const afterRename = await member.next('categories', (m) => m.categories.some((c) => c.id === infosId && c.name === 'Annonces'))
      expect(afterRename.categories.map((c) => c.name)).toEqual(['Annonces', 'Gaming'])

      // Reorder categories
      admin.send({ t: 'category', op: 'reorder', ids: [gamingId, infosId] })
      const afterReorder = await member.next('categories', (m) => m.categories[0]?.id === gamingId)
      expect(afterReorder.categories.map((c) => c.name)).toEqual(['Gaming', 'Annonces'])

      // Move general channel into Annonces, and Lounge into Gaming
      const general = admin.welcome.channels.find((c) => c.kind === 'text')!
      const lounge = admin.welcome.channels.find((c) => c.kind === 'voice')!

      admin.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: infosId })
      const afterMove1 = await member.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.categoryId === infosId)
      expect(afterMove1.channels.find((c) => c.id === general.id)?.categoryId).toBe(infosId)

      admin.send({ t: 'channel', op: 'set_category', id: lounge.id, categoryId: gamingId })
      const afterMove2 = await member.next('channels', (m) => m.channels.find((c) => c.id === lounge.id)?.categoryId === gamingId)
      expect(afterMove2.channels.find((c) => c.id === lounge.id)?.categoryId).toBe(gamingId)

      // Move general between categories (from Annonces to Gaming), then unassign back to null
      admin.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: gamingId })
      await member.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.categoryId === gamingId)

      admin.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: null })
      const afterUnassign = await member.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.categoryId === undefined)
      expect(afterUnassign.channels.find((c) => c.id === general.id)?.categoryId).toBeUndefined()

      // Delete Gaming category -> Lounge must NOT be deleted, only unassigned (categoryId = undefined)
      admin.send({ t: 'category', op: 'delete', id: gamingId })
      const afterDelete = await member.next('channels', (m) => (m.categories ?? []).every((c) => c.id !== gamingId))
      const loungeAfter = afterDelete.channels.find((c) => c.id === lounge.id)
      expect(loungeAfter).toBeDefined()
      expect(loungeAfter?.name).toBe('Vocal général')
      expect(loungeAfter?.categoryId).toBeUndefined()

      // Re-assign general to Annonces and verify persistence across restart
      admin.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: infosId })
      await member.next('channels', (m) => m.channels.find((c) => c.id === general.id)?.categoryId === infosId)

      admin.socket.close()
      member.socket.close()
      await srv.stop()

      const srv2 = start({ data: dir, port: 0, quiet: true })
      try {
        expect(srv2.store.categories().map((c) => c.name)).toEqual(['Annonces'])
        expect(srv2.store.channel(general.id)?.categoryId).toBe(infosId)
        expect(srv2.store.channel(lounge.id)?.categoryId).toBeUndefined()
      } finally {
        await srv2.stop()
      }
    } finally {
      try { await srv.stop() } catch {}
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('clone channel duplicates kind, settings, tags, readonly, closed, and categoryId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-clone-'))
    const srv = start({ legacyRoomKeys: true, data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    // A server made before categories came with it: its channels stand alone.
    for (const one of srv.store.categories()) srv.store.deleteCategory(one.id)
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')

      // Create category and a configured text channel inside it
      admin.send({ t: 'category', op: 'create', name: 'Staff' })
      const catsMsg = await admin.next('categories', (m) => m.categories.length === 1)
      const catId = catsMsg.categories[0]!.id

      admin.send({
        t: 'channel',
        op: 'create',
        name: 'annonces',
        kind: 'text',
        readonly: true,
        closed: true,
        categoryId: catId,
      })
      const afterCreate = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'annonces'))
      const src = afterCreate.channels.find((c) => c.name === 'annonces')!
      expect(src.categoryId).toBe(catId)
      expect(src.readonly).toBe(true)
      expect(src.closed).toBe(true)

      // Set tags on source channel
      srv.store.setRoomTags(src.id, ['news', 'vip'])

      // Clone the channel (closed standalone text stays visible to admin, hidden from uninvited member)
      admin.send({ t: 'channel', op: 'clone', id: src.id })
      const afterClone = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'annonces-copie'))
      const cloned = afterClone.channels.find((c) => c.name === 'annonces-copie')!
      expect(cloned.id).not.toBe(src.id)
      expect(cloned.kind).toBe('text')
      expect(cloned.categoryId).toBe(catId)
      expect(cloned.readonly).toBe(true)
      expect(cloned.closed).toBe(true)
      expect(cloned.tags).toEqual(['news', 'vip'])

      // Cloning again generates a unique suffix
      admin.send({ t: 'channel', op: 'clone', id: src.id })
      const afterClone2 = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'annonces-copie-2'))
      expect(afterClone2.channels.find((c) => c.name === 'annonces-copie-2')?.categoryId).toBe(catId)

      admin.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('non-admin cannot manage categories or clone/set_category, and invalid payloads fail with bad', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-cat-perm-'))
    const srv = start({ data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')
      const general = admin.welcome.channels.find((c) => c.kind === 'text')!

      member.send({ t: 'category', op: 'create', name: 'Nope' })
      expect((await member.next('error')).code).toBe('forbidden')

      member.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: null })
      expect((await member.next('error')).code).toBe('forbidden')

      member.send({ t: 'channel', op: 'clone', id: general.id })
      expect((await member.next('error')).code).toBe('forbidden')

      // Invalid payloads by admin
      admin.send({ t: 'category', op: 'create', name: '   ' })
      expect((await admin.next('error')).code).toBe('bad')

      admin.send({ t: 'category', op: 'delete', id: 'nonexistent' })
      expect((await admin.next('error')).code).toBe('bad')

      admin.send({ t: 'channel', op: 'set_category', id: general.id, categoryId: 'nonexistent' })
      expect((await admin.next('error')).code).toBe('bad')

      admin.send({ t: 'channel', op: 'clone', id: 'nonexistent' })
      expect((await admin.next('error')).code).toBe('bad')

      admin.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
