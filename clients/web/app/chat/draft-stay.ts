/** Whether what one is writing may leave in clear, to be translated by the server. */

/**
 * What is known of a draft's conversation at one moment. `open`: still the one on screen. `told`: the server said, on this
 * connection, whether it is encrypted. `encrypted`: it is.
 */
export interface DraftPlace { open: boolean; told: boolean; encrypted: boolean }

/** Why a draft stayed here. */
export type DraftStay = 'gone' | 'encrypted' | 'unknown'

/** Null when the words may go to the server in clear. What is not known counts as encrypted. */
export function draftStay(place: DraftPlace): DraftStay | null {
  if (!place.open) return 'gone'
  if (place.encrypted) return 'encrypted'
  return place.told ? null : 'unknown'
}

/** Runs `send` only if the words may leave: asked first, and again after `prepare`, which can take a while. */
export async function sendDraft<P, T>(
  place: () => DraftPlace,
  prepare: () => Promise<P>,
  send: (ready: P) => Promise<T>,
): Promise<{ stay: DraftStay } | { stay: null; answer: T }> {
  const before = draftStay(place())
  if (before) return { stay: before }
  const ready = await prepare()
  const after = draftStay(place())
  if (after) return { stay: after }
  return { stay: null, answer: await send(ready) }
}
