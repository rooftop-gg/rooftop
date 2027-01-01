import type { EncryptedMessageEnvelope } from '../../../shared/e2ee'
import type { MessagePersona } from '../../../shared/profiles'
import type { Pending } from './net'

/** Encrypts one of our messages, its style with it, for its conversation or room; null when it cannot be now. */
export type Seal = (channel: string, text: string, persona?: MessagePersona) => Promise<EncryptedMessageEnvelope | null>

/** Set once by the encryption (app/chat/e2ee.ts). Without it nothing goes to an encrypted conversation. */
export const seals: { dm: Seal | null; room: ((base: string, channel: string, text: string, persona?: MessagePersona) => ReturnType<Seal>) | null } = { dm: null, room: null }

/** How long one message may take to be encrypted before it says « not sent ». */
export const SEAL_WAIT = 15_000

/**
 * The last door before the network: what an outbox holds in clear for an encrypted conversation is encrypted first,
 * one message after the other. When it cannot be, the message says « not sent » and stays there, to be tried again.
 */
export function createSealing(on: {
  seal: () => Seal | null
  /** Still ours to send (not deleted, same account). */
  held: (one: Pending) => boolean
  sealed: (one: Pending) => void
  failed: (one: Pending) => void
}): (one: Pending) => void {
  const busy = new Set<string>()
  let last: Promise<void> = Promise.resolve()
  const run = async (one: Pending): Promise<void> => {
    const seal = on.seal()
    let envelope: EncryptedMessageEnvelope | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    // Its files went up in clear: they cannot follow it there, and it does not go without them.
    if (seal && !one.files?.length && on.held(one)) {
      envelope = await Promise.race([
        seal(one.channel, one.text, one.persona).catch(() => null),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SEAL_WAIT) }),
      ])
      clearTimeout(timer)
    }
    busy.delete(one.nonce)
    if (!on.held(one)) return
    if (envelope) { one.e2ee = envelope; on.sealed(one) } else on.failed(one)
  }
  return (one) => {
    if (busy.has(one.nonce)) return
    busy.add(one.nonce)
    last = last.then(() => run(one))
  }
}
