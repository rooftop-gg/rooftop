import { readPass, type AccountVerifyKey } from '../../shared/account'

/**
 * A pass lasts five minutes, a connection for days. When the server is replaced, the device signs again with the pass it came in by,
 * most often run out by then. The doorkeeper, which kept the line open all along, says when it was given that pass: it is read as of
 * then, as the server before did. Its signature, the sessions ended and the people barred are checked as for anyone, and on top of it
 * that the account is still there (`stands`): a pass that did not run out may be up to five minutes late on that, this one days.
 * Nobody can claim this from outside: the line's number is the doorkeeper's own, and it is asked, never believed.
 */
export async function readHeldPass(pass: unknown, key: AccountVerifyKey, address: string, line: string | undefined, stands?: (account: string, sid?: string) => boolean, gate = process.env.ROOFTOP_GATE): ReturnType<typeof readPass> {
  const now = await readPass(pass, key, address)
  if (now || !line || !gate || typeof pass !== 'string' || pass.length > 2000) return now
  const at = await fetch(`${gate.replace(/\/$/, '')}/gate/given`, { method: 'POST', body: JSON.stringify({ line, pass }), signal: AbortSignal.timeout(2000) })
    .then(async (answer) => answer.ok ? (await answer.json() as { at?: unknown }).at : null, () => null)
    .catch(() => null)
  const held = typeof at === 'number' && at > 0 && at <= Date.now() ? await readPass(pass, key, address, at) : null
  return held && !held.agent && (stands?.(held.account, held.sid) ?? true) ? held : null
}
