/** What « New room » asks of the server: a text room, a voice room or a category. */
import type { Channel, ClientMessage } from '../../../../shared/protocol'

export type RoomKind = 'text' | 'voice' | 'category'
export interface RoomDraft {
  kind: 'text' | 'voice'
  name: string
  topic: string
  categoryId: string | null
  closed: boolean
  encrypted: boolean
}

/** Only a text room is encrypted, and an encrypted room is private. */
export function roomRequest(draft: RoomDraft): ClientMessage {
  const encrypted = draft.kind === 'text' && draft.encrypted
  return {
    t: 'channel', op: 'create', name: draft.name, kind: draft.kind, ephemeral: false,
    ...(draft.closed || encrypted ? { closed: true } : {}),
    ...(encrypted ? { encrypted: true } : {}),
    ...(draft.categoryId ? { categoryId: draft.categoryId } : {}),
  }
}

/** The room just asked for, once it is there: of that kind and name, and not there before. */
export function roomMade(channels: readonly Channel[], asked: { kind: 'text' | 'voice'; name: string; before: ReadonlySet<string> }, norm: (text: string) => string): Channel | undefined {
  return channels.find((one) => one.kind === asked.kind && !asked.before.has(one.id) && norm(one.name) === norm(asked.name))
}
