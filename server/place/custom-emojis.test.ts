import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CUSTOM_EMOJIS_MAX, PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

// Minimal 1x1 transparent PNG
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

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

async function uploadPng(port: number, token: string): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/files?w=64&h=64&name=emoji.png`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'image/png',
    },
    body: PNG_1X1,
  })
  expect(res.status).toBe(200)
  const ref = (await res.json()) as { id: string }
  return ref.id
}

describe('custom server emojis CRUD, validation & reactions', () => {
  test('admin adds & deletes custom emojis, broadcasts live, enforces permissions, validation, reactions, and 50 cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-custom-emojis-'))
    const srv = start({ data: dir, port: 0, quiet: true })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')
      expect(admin.welcome.emojis).toEqual([])
      expect(member.welcome.emojis).toEqual([])

      const fileId = await uploadPng(srv.port, admin.welcome.upload!)

      // Non-admin member cannot add custom emojis
      member.send({ t: 'emoji', op: 'add', name: 'bob_emoji', fileId })
      const forbidden = await member.next('error')
      expect(forbidden.code).toBe('forbidden')

      // Invalid name rejected
      admin.send({ t: 'emoji', op: 'add', name: 'x', fileId })
      expect((await admin.next('error')).code).toBe('bad')

      // Missing fileId rejected
      admin.send({ t: 'emoji', op: 'add', name: 'gg_wp', fileId: 'missing_file' })
      expect((await admin.next('error')).code).toBe('bad')

      // Valid add succeeds and broadcasts to both admin and member
      admin.send({ t: 'emoji', op: 'add', name: 'GG_WP', fileId })
      const adminBroadcast = await admin.next('emojis')
      const memberBroadcast = await member.next('emojis')
      expect(adminBroadcast.emojis).toHaveLength(1)
      expect(adminBroadcast.emojis[0]!.name).toBe('gg_wp')
      expect(adminBroadcast.emojis[0]!.fileId).toBe(fileId)
      expect(memberBroadcast.emojis).toEqual(adminBroadcast.emojis)

      // Duplicate name rejected with name_taken
      admin.send({ t: 'emoji', op: 'add', name: 'gg_wp', fileId })
      expect((await admin.next('error')).code).toBe('name_taken')

      // Newly joining member receives emojis in welcome
      const charlie = await person(srv.port, 'Charlie')
      expect(charlie.welcome.emojis).toHaveLength(1)
      expect(charlie.welcome.emojis![0]!.name).toBe('gg_wp')

      // Member can react with `:gg_wp:` and standard Unicode emoji, but not nonexistent `:bogus:`
      const general = admin.welcome.channels.find((c) => c.kind === 'text')!
      admin.send({ t: 'say', channel: general.id, text: 'hello :gg_wp:' })
      const msg = await member.next('message')

      member.send({ t: 'react', message: msg.message.id, emoji: ':gg_wp:' })
      const rx1 = await member.next('reactions')
      expect(rx1.reactions).toEqual([{ emoji: ':gg_wp:', by: [member.welcome.me] }])

      member.send({ t: 'react', message: msg.message.id, emoji: '🔥' })
      const rx2 = await member.next('reactions')
      expect(rx2.reactions.some((r) => r.emoji === '🔥')).toBe(true)

      member.send({ t: 'react', message: msg.message.id, emoji: ':nonexistent:' })
      expect((await member.next('error')).code).toBe('bad')

      // Admin deletes the custom emoji -> live broadcast removes it
      const createdId = adminBroadcast.emojis[0]!.id
      admin.send({ t: 'emoji', op: 'delete', id: createdId })
      const afterDel = await member.next('emojis')
      expect(afterDel.emojis).toEqual([])

      // Store enforces CUSTOM_EMOJIS_MAX (50) cap
      for (let i = 0; i < CUSTOM_EMOJIS_MAX; i++) {
        const res = srv.store.addCustomEmoji(`em_${String(i).padStart(2, '0')}`, fileId, admin.welcome.me)
        expect(typeof res).toBe('object')
      }
      admin.send({ t: 'emoji', op: 'add', name: 'em_overflow', fileId })
      expect((await admin.next('error')).code).toBe('emojis_max')

      admin.socket.close()
      member.socket.close()
      charlie.socket.close()
    } finally {
      srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
