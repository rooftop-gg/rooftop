/** Proving who one is: device keys, passkeys, codes and QR sign-in. */

/** The public half of a member's key (a JWK, ECDSA P-256): what the server knows them by. */
export interface PublicKey {
  kty: string
  crv: string
  x: string
  y: string
}

/**
 * An account is a member with a passkey: the same person from any browser that holds it, with
 * nothing to remember and no mail. A passkey belongs to the address it was made on (`rp`), so it
 * is offered on the server's own page only; anywhere else (a phone app, a page served by another
 * server) a device joins an account with a code read from a device already in.
 */
export interface PasskeyRef {
  id: string
  /** Where it was made, in the words of the browser that made it. */
  label: string
  added: number
  used: number | null
}

/** What an authenticator answers when asked to prove an account (WebAuthn `get`), base64url. */
export interface PasskeyProof {
  id: string
  /** The authenticator's data. */
  data: string
  /** What the browser says it was asked (clientDataJSON). */
  client: string
  signature: string
}

/** A passkey just made (WebAuthn `create`), base64url; `key` is its public half (SPKI). */
export interface PasskeyMade {
  id: string
  key: string
  data: string
  client: string
  label: string
}

/** How long a code that lets another device into an account lasts, and its length. */
export const CODE_TTL = 5 * 60 * 1000

export const CODE_LENGTH = 8

/** How long a QR code shown at the door can be scanned. */
export const QR_TTL = 2 * 60 * 1000

/** The longest `nonce` a `say` may carry: anything longer is not one. */
export const NONCE_MAX = 64

/** A send's own name as the server takes it: a short string, else none. */
export const cleanNonce = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= NONCE_MAX ? value : undefined
