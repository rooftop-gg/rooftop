import type { PasskeyMade, PasskeyProof } from '../../../shared/protocol'

/**
 * Passkeys, the browser's half. A passkey lives where this person's passwords live (the phone,
 * the computer, a password manager) and answers for one address only, after a fingerprint, a
 * face or the screen lock. Nothing is typed and nothing can be phished or forgotten.
 */

const bytes = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
const text = (buffer: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/**
 * Whether this page may use the passkeys of a server: the browser knows how, and the page is at
 * the address they are tied to. A phone app, or a page served by another server, is not.
 */
export const canPasskey = (rp: string | undefined): boolean =>
  !!rp && isSecureContext && typeof PublicKeyCredential === 'function' && (location.hostname === rp || location.hostname.endsWith(`.${rp}`))

/** Where a passkey was made, in a few words: « Chrome on Linux ». */
function where(): string {
  const agent = navigator.userAgent
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A browser'
  const system = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android' : /Mac OS X/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : ''
  return system ? `${browser} on ${system}` : browser
}

export interface PasskeyPrfResult {
  prfSupported: boolean
  prfSecretB64?: string
}

const toStdBase64 = (buf: ArrayBuffer | Uint8Array): string => {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < arr.length; i += 1) s += String.fromCharCode(arr[i]!)
  return btoa(s)
}

interface PrfExtensionResults {
  prf?: {
    enabled?: boolean
    results?: { first?: ArrayBuffer }
  }
}

function readPrfResult(cred: PublicKeyCredential): PasskeyPrfResult {
  try {
    const ext = cred.getClientExtensionResults() as PrfExtensionResults
    const first = ext?.prf?.results?.first
    if (first && first.byteLength >= 32) {
      return { prfSupported: true, prfSecretB64: toStdBase64(first) }
    }
    return { prfSupported: Boolean(ext?.prf?.enabled) }
  } catch {
    return { prfSupported: false }
  }
}

/** Make a passkey for a member of a server. The device asks for a fingerprint, a face or its lock. */
export async function makePasskey(asked: { challenge: string; rp: string; place: string; id: string; name: string; held: string[] }): Promise<PasskeyMade> {
  const made = await navigator.credentials.create({
    publicKey: {
      challenge: bytes(asked.challenge),
      rp: { id: asked.rp, name: asked.place },
      user: { id: new TextEncoder().encode(asked.id), name: asked.name, displayName: asked.name },
      // P-256, and RSA for the Windows authenticators that give nothing else.
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      // Kept on the device, so that coming back needs no name typed first.
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      excludeCredentials: asked.held.map((id) => ({ type: 'public-key', id: bytes(id) })),
      attestation: 'none',
    },
  }) as PublicKeyCredential | null
  if (!made) throw new Error('no passkey was made')
  const answer = made.response as AuthenticatorAttestationResponse
  const key = answer.getPublicKey()
  if (!key) throw new Error('this device makes a kind of key the server does not read')
  return { id: text(made.rawId), key: text(key), data: text(answer.getAuthenticatorData()), client: text(answer.clientDataJSON), label: where() }
}

/** Whether the browser can offer a passkey from inside a field, among what it proposes to fill in. */
export const canOfferPasskey = async (rp: string | undefined): Promise<boolean> =>
  canPasskey(rp) && !!(await (PublicKeyCredential as unknown as { isConditionalMediationAvailable?: () => Promise<boolean> }).isConditionalMediationAvailable?.().catch(() => false))

/**
 * Prove an account with a passkey this device holds for the server, over the nonce it gave.
 * With `offered`, nothing is asked: the browser lists the passkey in the field that says it
 * takes one, and this answers if the person picks it (until the signal says to stop waiting).
 */
export async function provePasskey(challenge: string, rp: string, offered?: AbortSignal): Promise<PasskeyProof> {
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: bytes(challenge),
      rpId: rp,
      userVerification: 'preferred',
    },
    ...(offered ? { mediation: 'conditional' as CredentialMediationRequirement, signal: offered } : {}),
  }) as PublicKeyCredential | null
  if (!got) throw new Error('no passkey answered')
  const answer = got.response as AuthenticatorAssertionResponse
  return { id: text(got.rawId), data: text(answer.authenticatorData), client: text(answer.clientDataJSON), signature: text(answer.signature) }
}

/**
 * Evaluate WebAuthn PRF directly against an existing passkey (1-click Touch ID / Face ID / Windows Hello)
 * to wrap or unwrap the zero-knowledge E2EE Account Master Key without typing any passphrase.
 * Returns null gracefully when the platform authenticator does not support the PRF extension.
 */
export async function evaluatePasskeyPrf(
  rp: string,
  prfSalt: Uint8Array,
  allowCredentialId?: string,
): Promise<{ credId: string; prfSecretB64: string } | null> {
  if (!canPasskey(rp)) return null
  const challenge = crypto.getRandomValues(new Uint8Array(32))
  let got: PublicKeyCredential | null = null
  try {
    got = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: rp,
        userVerification: 'required',
        ...(allowCredentialId ? { allowCredentials: [{ type: 'public-key', id: bytes(allowCredentialId) }] } : {}),
        extensions: { prf: { eval: { first: new Uint8Array(prfSalt) } } } as AuthenticationExtensionsClientInputs,
      },
    }) as PublicKeyCredential | null
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError' || err.name === 'NotSupportedError')) {
      return null
    }
    throw err
  }
  if (!got) return null
  const prf = readPrfResult(got)
  if (!prf.prfSecretB64) return null
  return { credId: text(got.rawId), prfSecretB64: prf.prfSecretB64 }
}
