import type { ServerWebSocket } from 'bun'
import { readHeldPass } from '../gate/held-pass'
import { SUPPORT_BOT_NAME } from '../../shared/home'
import { cleanName, CODE_LENGTH, CODE_TTL, PROTOCOL, QR_TTL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { GUEST_AWAY_MS, stepIn } from '../../shared/roles'
import { cleanEmail, mailCodes } from '../services/mail'
import { hasForbiddenIdentityText, isReservedOfficialName } from '../services/safety'
import { base64url, identify, newKey, same } from './keys'
import { isOwner, ownerAccount, setOwner } from './owner'
import { prove } from './passkey'
import type { Place, Session } from './types'

/** The door: who comes in, by which proof, and the codes, links and keys that let someone in. */
export const openDoor = (place: Place) => {
  const { given, store, password, sockets, uploads, waiting, hushed, serverDeafened, tell, fail, refuse } = place

  /**
   * The address passkeys are tied to: the one people open, or else the one this connection
   * came by. A passkey made on one address does not open another.
   */
  const rpOf = (host: string): string => {
    try { return given.url ? new URL(given.url).hostname : host } catch { return host }
  }
  const getSend = (): typeof given.mail => (given.getMail ? given.getMail() : given.mail)
  const hasMail = (): boolean => Boolean(getSend())
  const codesByMail = mailCodes(
    async (to, subject, text, html) => {
      const send = getSend()
      if (!send) throw new Error('mail_off')
      await send(to, subject, text, html)
    },
    () => store.setting('name') ?? 'My server',
  )
  /** A budget per socket: 20 messages at once then 10 a second. */
  const allowed = (session: Session): boolean => {
    const now = performance.now()
    const elapsed = (now - session.stamp) / 1000
    session.stamp = now
    session.tokens = Math.min(20, session.tokens + elapsed * 10)
    if (session.tokens < 1) return false
    session.tokens -= 1
    return true
  }
  /** What someone is told about their own account. */
  const accountOf = (id: string, challenge?: string): ServerMessage => {
    const email = store.emailOf(id)
    return { t: 'account', passkeys: store.passkeysOf(id), ...(email ? { email } : {}), ...(challenge ? { challenge } : {}) }
  }
  /**
   * An email at the door or once in: mail a code, or say what a code is worth. Whether an
   * address has an account is told only to whoever holds its code.
   */
  async function email(ws: ServerWebSocket<Session>, message: Extract<ClientMessage, { t: 'email' }>): Promise<void> {
    const say = (state: Extract<ServerMessage, { t: 'email' }>['state']): void => tell(ws, { t: 'email', state })
    if (!hasMail()) return say('off')
    const address = cleanEmail(message.email)
    if (!address) return say('bad')
    if (message.code === undefined) {
      ws.data.mails += 1
      if (ws.data.mails > 5) return say('slow')
      const asked = await codesByMail.ask(address, message.lang === 'fr' ? 'fr' : 'en')
      return say(asked === 'failed' ? 'bad' : asked)
    }
    const id = ws.data.id
    // At the door the code is only looked at: the hello that follows spends it.
    if (!id) return say(codesByMail.check(address, message.code, false) ? (store.memberByEmail(address) ? 'known' : 'new') : 'wrong')
    const owner = store.memberByEmail(address)
    if (owner && owner.id !== id) return say(codesByMail.check(address, message.code, false) ? 'taken' : 'wrong')
    // A Rooftop-account-bound member may only attach a local Place email from a verified, non-revoked account session.
    const bound = store.accountOfMember(id)
    if (bound && (!ws.data.accountAuthed || given.isSidRevoked?.(bound, ws.data.sid ?? undefined))) return say('wrong')
    if (!codesByMail.check(address, message.code, true)) return say('wrong')
    store.setEmail(id, address, ws.data.sid ?? null)
    say('saved')
    tell(ws, accountOf(id))
  }
  /**
   * Codes that let one more device into an account: one at a time per member, used once, gone
   * after a few minutes. Never stored.
   */
  const codes = new Map<string, { member: string; until: number; createdSid: string | null }>()
  const misses: number[] = []
  const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
  function newCode(memberId: string, createdSid?: string | null): { code: string; until: number } {
    const now = Date.now()
    for (const [code, held] of codes) if (held.member === memberId || held.until < now) codes.delete(code)
    let code = ''
    while (code.length < CODE_LENGTH) {
      // Bytes past the last whole run of the alphabet are thrown away, so every letter is as likely.
      for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH))) if (byte < 240 && code.length < CODE_LENGTH) code += LETTERS[byte % LETTERS.length]
    }
    const until = now + CODE_TTL
    codes.set(code, { member: memberId, until, createdSid: createdSid ?? null })
    return { code, until }
  }
  function clearCodesForMember(memberId: string, opts: { sid?: string; keepSid?: string | null; all?: boolean } = {}): void {
    for (const [code, held] of codes) {
      if (held.member !== memberId) continue
      if (opts.all) {
        codes.delete(code)
      } else if (opts.sid) {
        if (held.createdSid === opts.sid) codes.delete(code)
      } else if (opts.keepSid !== undefined) {
        if (!opts.keepSid || held.createdSid !== opts.keepSid) codes.delete(code)
      }
    }
  }
  function redeem(raw: unknown): { member: string; createdSid: string | null } | null {
    const now = Date.now()
    // Guessing is slow: after ten wrong codes in a minute, none is taken for the rest of it.
    while (misses.length && now - misses[0]! > 60_000) misses.shift()
    if (misses.length >= 10) return null
    const code = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    const found = codes.get(code)
    codes.delete(code)
    if (!found || found.until < now) { misses.push(now); return null }
    return { member: found.member, createdSid: found.createdSid }
  }
  async function hello(ws: ServerWebSocket<Session>, message: Extract<ClientMessage, { t: 'hello' }>): Promise<void> {
    if (message.protocol !== PROTOCOL) return refuse(ws, 'protocol')
    if (password && !same(String(message.password ?? ''), password)) return refuse(ws, 'password')
    const nonce = ws.data.nonce
    // One signature per nonce: a second hello on this socket has nothing left to sign.
    ws.data.nonce = ''
    const device = nonce ? await identify(message.key, String(message.signature ?? ''), nonce) : null
    if (!device) return refuse(ws, 'identity')
    ws.data.key = device
    // Who this device is: itself, or the account it was let into, now or some time before.
    const priorDeviceId = store.deviceMember(device) ?? device
    let id = priorDeviceId
    let fresh = ''
    let spend: (() => boolean) | null = null
    let provedLocalMember = false
    let account = false
    // A Rooftop account says who this is from any computer, and a pass that does not hold says nothing.
    // AI agent passes (`agent: true`) are strictly scoped to `/api/agent/*` and NEVER authenticate to places.
    const rawSignedIn = await readHeldPass(message.account, given.accountKey, ws.data.rp, ws.data.line, given.stands)
    // Gone while all this was read: nothing would ever say they left.
    if (ws.readyState !== WebSocket.OPEN || place.shutDown) return
    if (rawSignedIn && !rawSignedIn.agent && (rawSignedIn.act === 'forget' || given.isSidRevoked?.(rawSignedIn.account, rawSignedIn.sid))) {
      return refuse(ws, 'identity')
    }
    const signedIn = rawSignedIn && !rawSignedIn.agent && rawSignedIn.act !== 'forget' ? rawSignedIn : null
    if (signedIn) {
      const owner = store.memberOfAccount(signedIn.account)
      if (owner) { id = owner.id; account = true }
      // This device is someone else's account, or holds an old unlinked banned device row:
      // a clean signed-in account must never inherit another account's row or a banned anonymous row.
      else if (store.accountOfMember(id) || store.member(id)?.banned) { id = crypto.randomUUID(); account = true }
    }
    let linkSid: string | null = signedIn?.sid ?? null
    if (message.passkey !== undefined) {
      const kept = store.passkey(String(message.passkey?.id ?? ''))
      const proved = kept ? prove(message.passkey, kept, { challenge: nonce, rp: ws.data.rp }) : null
      const owner = kept ? store.member(kept.member) : null
      if (!kept || !proved || !owner) return refuse(ws, 'passkey')
      if (given.allowGuest?.() === false && !owner.account && !store.emailOf(owner.id) && !owner.admin) return refuse(ws, 'identity')
      const linkedAccount = store.accountOfMember(kept.member)
      if (linkedAccount && given.isSidRevoked?.(linkedAccount, kept.createdSid ?? undefined)) {
        if (kept.createdSid) store.removePasskeysForSid(kept.member, kept.createdSid)
        else store.removePasskey(kept.id, kept.member)
        return refuse(ws, 'passkey')
      }
      store.usedPasskey(kept.id, proved.counter)
      id = kept.member
      provedLocalMember = true
      account = true
      linkSid = kept.createdSid ?? linkSid
    } else if (message.code !== undefined) {
      const redeemed = redeem(message.code)
      const owner = redeemed ? store.member(redeemed.member) : null
      if (!redeemed || !owner) return refuse(ws, 'code')
      if (given.allowGuest?.() === false && !owner.account && !store.emailOf(owner.id) && !owner.admin) return refuse(ws, 'identity')
      const linkedAccount = store.accountOfMember(redeemed.member)
      if (linkedAccount && given.isSidRevoked?.(linkedAccount, redeemed.createdSid ?? undefined)) {
        return refuse(ws, 'code')
      }
      id = redeemed.member
      provedLocalMember = true
      account = true
      linkSid = redeemed.createdSid ?? linkSid
    } else if (message.email !== undefined) {
      if (!hasMail()) return refuse(ws, 'code')
      // The address is theirs: the code mailed to it says so. An account under it is the one
      // this device joins; none yet, and the address becomes the account of whoever comes in.
      const address = cleanEmail(message.email)
      if (!address || !codesByMail.check(address, message.emailCode, false)) return refuse(ws, 'code')
      const owner = store.memberByEmail(address)
      if (owner) {
        const linkedAccount = store.accountOfMember(owner.id)
        const eSid = store.emailSidOf(owner.id)
        if (linkedAccount && given.isSidRevoked?.(linkedAccount, eSid ?? undefined)) {
          if (eSid) store.clearEmailForSid(owner.id, eSid)
          else store.clearOtherEmail(owner.id, null)
          return refuse(ws, 'code')
        }
        id = owner.id
        provedLocalMember = true
        account = true
        linkSid = eSid ?? linkSid
      } else {
        fresh = address
      }
      // Spent once nothing else can turn them away: a missing name must not cost the code.
      spend = () => codesByMail.check(address, message.emailCode, true)
    }
    // A member row bound to a Rooftop account must NEVER be hijacked by another account, bypassed by an
    // unlinked fresh email address, or entered via a bare/revoked device key.
    const boundAccount = store.accountOfMember(id)
    if (signedIn && boundAccount && signedIn.account !== boundAccount) {
      return refuse(ws, 'identity')
    }
    if (fresh && boundAccount && signedIn?.account !== boundAccount) {
      return refuse(ws, 'identity')
    }
    if (fresh && !boundAccount) account = true
    const localLink = store.localDeviceLink(device, id)
    const localLinkRevoked = Boolean(
      localLink && boundAccount && given.isSidRevoked?.(boundAccount, localLink.createdSid ?? undefined),
    )
    if (localLinkRevoked) {
      if (localLink?.createdSid) store.removeDevicesForSid(id, localLink.createdSid)
      else store.removeDevice(device, id)
    }
    const deviceLinkedLocally = Boolean(localLink && !localLinkRevoked)
    if (!linkSid && deviceLinkedLocally && localLink?.createdSid) linkSid = localLink.createdSid
    if (boundAccount && !provedLocalMember && !deviceLinkedLocally && signedIn?.account !== boundAccount) {
      return refuse(ws, 'identity')
    }
    const verifiedHandle = signedIn?.name ? cleanName(signedIn.name) : ''
    const livePlaceEmail = Boolean(
      store.emailOf(id) && (!boundAccount || !given.isSidRevoked?.(boundAccount, store.emailSidOf(id) ?? undefined)),
    )
    const linkedLocalAuth = Boolean(provedLocalMember || livePlaceEmail || (!boundAccount && store.passkeysOf(id).length > 0) || deviceLinkedLocally || (!boundAccount && store.member(id)?.admin === true))
    if (!signedIn && !account && !linkedLocalAuth && given.allowGuest?.() === false) return refuse(ws, 'identity')
    const name = verifiedHandle || cleanName(message.name)
    const known = store.member(id)
    // Someone new, where people come by invitation: the key their invitation carried, or the admin's, which sets the place up.
    const asked = invite()
    // So is someone who left, or was removed: their old key is no way back, and only they can say they want in again.
    // In the place everyone shares (`given.open`), anyone may walk in with a display name (no secret invite wall);
    // in a public hosted place (`access_mode === 'public'`), any authenticated Rooftop account may join in 1 click without an invite key;
    // A private hosted place (an old 'link' one too) still requires the invitation key for new non-members.
    const publicAccountJoin = (!known || known.left) && store.setting('access_mode') === 'public' && !!signedIn
    // A guest (no account, nothing to lead) away a week is someone new again: the link it came by, or no way in.
    const guestAway = !!known && !known.left && !signedIn && !account && stepIn(null, known) === 'guest' && Date.now() - store.seen(known.id) > GUEST_AWAY_MS
    // Whoever created the space comes in by their account, from any device, without a key to keep.
    const owns = isOwner(store, signedIn?.account)
    if ((!known || known.left || guestAway) && asked && !given.open && !publicAccountJoin && !owns && !same(String(message.invite ?? ''), asked) && !holdsAdminKey(message.admin)) return refuse(ws, 'invite')
    // Signed-in accounts with a verified handle (`signedIn.name`) are guarded on new claims in /account and grandfathered here;
    // any newcomer using a client-supplied name (`!verifiedHandle`) is blocked from picking reserved official/team names.
    if (name && (hasForbiddenIdentityText(name) || (!known && !verifiedHandle && isReservedOfficialName(name)))) return refuse(ws, 'name')
    if (!known && (!name || (!signedIn && nameInUse(name, id)))) return refuse(ws, 'name')
    if (known?.banned) return refuse(ws, 'banned')
    const tied = signedIn?.account ?? (known ? store.accountOfMember(known.id) : null)
    if (tied && given.barred(tied)) return refuse(ws, 'banned')
    // Rejoining the shared open hub after explicitly leaving requires explicit user intent (`rejoin: true`),
    // so unattended reconnects, sleep/wake retries, and older clients can never silently undo a leave.
    if (given.open && signedIn && (known?.left || given.hasLeftMain?.(signedIn.account)) && message.rejoin !== true) {
      return refuse(ws, 'left')
    }
    if (spend && !spend()) return refuse(ws, 'code')
    if (provedLocalMember && id !== device) store.linkDevice(device, id, linkSid)
    const rawProfileName = signedIn ? given.accountDisplayName?.of(signedIn.account) : undefined
    const homeKnowsDisplay = rawProfileName !== undefined
    const rawCleanedProfileName = typeof rawProfileName === 'string' ? cleanName(rawProfileName) : ''
    const profileName = rawCleanedProfileName && !hasForbiddenIdentityText(rawCleanedProfileName) && rawCleanedProfileName.toLowerCase() !== SUPPORT_BOT_NAME.toLowerCase() ? rawCleanedProfileName : ''
    // A name at the door is for someone new. Someone known is called what the server remembers,
    // from any of their devices, until they change it themselves (« rename »).
    if (!known) {
      const initialName = (profileName && !nameInUse(profileName, id)) ? profileName : name
      store.admit(id, initialName, signedIn?.account ?? null)
      if (fresh) store.setEmail(id, fresh, linkSid)
      // Whoever came first created it; the second is the friend it was created for.
      const many = store.memberCount()
      if (many <= 2) given.reached?.(many === 1 ? 'entered' : 'friend')
    }
    else {
      if (known.left) store.setLeft(id, false)
      if (fresh) store.setEmail(id, fresh, linkSid)
    }
    // Single-owner invariant: a brand-new open hub lets its first signed-in account lead until an explicit
    // owner or platform owner arrives, at which point ownership transfers atomically (never leaving two owners).
    const currentOwner = store.members().find((m) => m.admin && !m.left && !m.banned) ?? null
    const platformOwnsHub = Boolean(given.open && signedIn && given.isPlatformOwner?.(signedIn.account))
    const shouldTakeHubOwner = platformOwnsHub && (!currentOwner || !(currentOwner.account && given.isPlatformOwner?.(currentOwner.account)))
    if (given.open && signedIn && !store.hasAdmin()) {
      store.makeAdmin(id)
    } else if ((owns || shouldTakeHubOwner) && !store.member(id)?.admin) {
      const demoted = store.makeAdmin(id)
      for (const prevId of demoted) {
        place.members.announce(prevId)
        place.rights.changed({ memberIds: new Set([prevId]) })
      }
    }
    // Come by a friend's link, or created it: on one's list of spaces, as one's own.
    if (signedIn && (owns || (!!asked && same(String(message.invite ?? ''), asked)))) given.onCame?.(signedIn.account)
    // Any other way in makes a member too: on the list as well, which is where a server is left from.
    else if (signedIn) given.onVisited?.(signedIn.account)
    if (signedIn) {
      ws.data.sid = signedIn.sid ?? null
      ws.data.accountAuthed = true
      store.tieAccount(id, signedIn.account)
      if (ws.data.ip) given.onSignal?.(signedIn.account, 'ip', ws.data.ip)
      given.onSignal?.(signedIn.account, 'device', device)
      if (signedIn.email || signedIn.createdAt) given.onProfile?.(signedIn.account, signedIn.email, signedIn.createdAt)
      given.onArrived?.(signedIn.account, signedIn.name)
      // SOTA single-session handoff: retire any unsigned guest ghost for this device or same-IP name
      // BEFORE checking `nameInUse` so a user's own guest row never blocks their verified @handle rename.
      // Transfer private room keys STRICTLY on cryptographic device-keypair continuity (`transferKeys = true`),
      // NEVER on shared-IP display-name matches (prevents CGNAT/shared-LAN private room key takeover).
      const retireGuestGhost = (ghostId: string, transferKeys: boolean): void => {
        if (!ghostId || ghostId === id) return
        const ghost = store.member(ghostId)
        if (!ghost || ghost.left || store.accountOfMember(ghostId) || store.emailOf(ghostId) || store.passkeysOf(ghostId).length > 0) return
        if (transferKeys) store.transferRoomKeys(ghostId, id)
        const ghostSockets = sockets.get(ghostId)
        for (const s of ghostSockets ?? []) tell(s, { t: 'error', code: 'call_moved' })
        place.voice.leave(ghostId, true)
        store.setLeft(ghostId, true)
        if (ghostSockets) {
          sockets.delete(ghostId)
          for (const s of ghostSockets) {
            uploads.delete(s.data.upload)
            try { s.close(1000, 'call_moved') } catch { /* closing */ }
          }
        }
        place.members.announce(ghostId)
      }
      if (priorDeviceId !== id) retireGuestGhost(priorDeviceId, true)
      if (ws.data.ip) {
        // Match ONLY the ES256-verified @handle (never a free-form display name) to prevent shared-IP guest takeover.
        const lowerName = name.toLowerCase()
        for (const [otherId, otherSockets] of [...sockets.entries()]) {
          // The address first: it is at hand, and few share one. The rest is read from the disk, for everyone here.
          if (otherId === id || ![...otherSockets].some((s) => s.data.ip === ws.data.ip)) continue
          if (store.accountOfMember(otherId) || store.emailOf(otherId) || store.passkeysOf(otherId).length > 0) continue
          const otherRow = store.member(otherId)
          if (!otherRow || otherRow.left || otherRow.name.toLowerCase() !== lowerName) continue
          retireGuestGhost(otherId, false)
        }
      }
      // Sync member name from active profile display name (or verified @handle when home says display_name is null)
      // unless admin-locked or explicitly given a place-local nickname. Ignore stale unexpired place passes whose `exp`
      // predates a newer verified handle already recorded for this member.
      const current = store.member(id)
      const prevExp = store.handleExp(id)
      const stalePass = Boolean(prevExp > 0 && signedIn.exp < prevExp)
      const effectiveHandle = stalePass && current?.handle ? current.handle : name
      const desiredName = profileName || effectiveHandle
      if (current && desiredName && current.name.toLowerCase() === desiredName.toLowerCase() && store.localNamed(id)) {
        store.setLocalNamed(id, false)
      }
      const followsHome = !known
        || (!store.localNamed(id) && (homeKnowsDisplay || !known.handle || known.name === known.handle))
      const shouldSync = Boolean(current && desiredName && current.name !== desiredName && !store.named(id) && followsHome)
      const canRename = shouldSync && !nameInUse(desiredName, id)
      if (canRename) store.rename(id, desiredName)
      if (!stalePass && (homeKnowsDisplay || !shouldSync || canRename)) {
        store.setProfileMeta(id, { handle: name })
        store.setHandleExp(id, signedIn.exp)
      }
      const canonical = given.accountAvatar?.of(signedIn.account)
      if (canonical !== undefined && store.member(id)?.avatar !== canonical) store.setAvatar(id, canonical)
      if (given.accountMood?.set && store.member(id)?.mood !== null) store.setMood(id, null)
    } else if (linkSid) {
      ws.data.sid = linkSid
    }
    if (claim(id, message.admin) && signedIn?.account && !ownerAccount(store)) setOwner(store, signedIn.account)
    comeIn(ws, id)
  }
  /** Someone is let in: this connection is theirs from now on. */
  function comeIn(ws: ServerWebSocket<Session>, id: string): void {
    waiting.delete(ws.data.pass)
    ws.data.pass = ''
    ws.data.id = id
    // The same person from another tab or device is here twice: both hear everything.
    const mine = sockets.get(id) ?? new Set()
    mine.add(ws)
    sockets.set(id, mine)
    uploads.set(ws.data.upload, id)
    // Whoever is in can invite, a guest excepted (they share their own room's link): the key goes with the welcome.
    store.setSeen(id)
    const key = place.rights.mayInvite(id) ? invite() : ''
    const myAccount = store.accountOfMember(id)
    const isStaff = !!(myAccount && given.isStaff?.(myAccount))
    const welcomeChannels = place.rooms.channelsFor(id)
    const welcomeCaps = place.rights.placeCaps(id)
    const canSeeBans = isStaff || welcomeCaps.banMembers || welcomeCaps.removeMembers || welcomeCaps.viewAuditLog
    const welcomeRows = canSeeBans ? [...store.activeMembers(), ...store.bannedMembers()] : store.activeMembers()
    place.page.welcomed()
    tell(ws, { t: 'welcome', me: id, info: place.page.info(true), channels: welcomeChannels, categories: store.categories(), roles: store.roles(), members: place.members.membersOf(welcomeRows, id, isStaff), emojis: store.customEmojis(), events: place.events.visibleEventsFor(id), upload: ws.data.upload, caps: welcomeCaps, ...(key ? { invite: key } : {}), ...(isStaff ? { staff: true as const } : {}) })
    tell(ws, accountOf(id))
    // Back in, one hears again where a mod cut one's mic or deafened them: the app holds it off from the start.
    for (const key of hushed) if (key.endsWith(`\n${id}`)) tell(ws, { t: 'room_muted', channel: key.slice(0, -id.length - 1) })
    for (const key of serverDeafened) if (key.endsWith(`\n${id}`)) tell(ws, { t: 'room_deafened', channel: key.slice(0, -id.length - 1) })
    const initialReads = place.reads.readsOf(id, welcomeChannels)
    tell(ws, { t: 'reads', reads: initialReads })
    // Replay recent deletions (last 24 h, bounded) for visible channels so clients reconnecting after a drop or
    // server restart (including older desktop versions <= 2308) immediately evict purged messages from memory/cache.
    if (!(myAccount && given.safety?.isShadowbanned(myAccount))) {
      const visibleChannels = new Set(welcomeChannels.map((c) => c.id))
      for (const gone of store.recentUnsaid(Date.now() - 24 * 3_600_000)) {
        const base = gone.parentChannel ?? gone.channel
        const scope = place.rights.roomOf(base)?.id ?? base
        if (visibleChannels.has(base) || visibleChannels.has(scope)) {
          tell(ws, { t: 'unsaid', channel: gone.channel, message: gone.message })
        }
      }
    }
    if (myAccount) place.reads.syncAccountReads(id, initialReads)
    place.members.announce(id)
  }
  async function wait(ws: ServerWebSocket<Session>, message: Extract<ClientMessage, { t: 'qr' }>): Promise<void> {
    if (message.protocol !== PROTOCOL) return refuse(ws, 'protocol')
    if (password && !same(String(message.password ?? ''), password)) return refuse(ws, 'password')
    const nonce = ws.data.nonce
    ws.data.nonce = ''
    const device = nonce ? await identify(message.key, String(message.signature ?? ''), nonce) : null
    if (!device) return refuse(ws, 'identity')
    const now = Date.now()
    for (const [pass, held] of waiting) if (held.until < now || held.ws === ws) waiting.delete(pass)
    if (waiting.size >= 2000) return fail(ws, 'slow_down')
    const pass = base64url(crypto.getRandomValues(new Uint8Array(18)))
    const until = now + QR_TTL
    waiting.set(pass, { ws, device, until })
    ws.data.pass = pass
    // Something new to sign: the one given at the door was spent proving the device.
    ws.data.nonce = base64url(crypto.getRandomValues(new Uint8Array(24)))
    tell(ws, { t: 'qr', pass, until, nonce: ws.data.nonce })
  }
  /** True when newcomers need an invitation key: hosted invite places, or standalone servers set to Invite only. */
  const usesInvite = (): boolean => !given.open && (Boolean(given.byInvitation) || store.setting('access_mode') === 'private')
  /** The key an invitation to this place carries, where people come by invitation: made once, kept with the place. */
  function invite(): string {
    if (!usesInvite()) return ''
    let key = store.setting('invite')
    if (!key) { key = newKey(); store.setSetting('invite', key) }
    return key
  }
  const holdsAdminKey = (key: unknown): boolean => {
    const expected = store.setting('admin_key')
    return typeof key === 'string' && !!key && !!expected && same(key, expected)
  }
  /** The key printed at first start makes its bearer the admin, once. */
  function claim(id: string, key: unknown): boolean {
    if (!holdsAdminKey(key)) return false
    const demoted = store.makeAdmin(id)
    store.setSetting('admin_key', '')
    for (const prevId of demoted) {
      place.members.announce(prevId)
      place.rights.changed({ memberIds: new Set([prevId]) })
    }
    return true
  }
  /** Someone connected right now goes by this name: a name proves nothing, so two at once would let anyone pass for anyone. */
  const nameInUse = (name: string, id: string): boolean => store.accountNamed(name, id) || [...sockets.keys()].some((other) => other !== id && store.member(other)?.name.toLowerCase() === name.toLowerCase())

  return { rpOf, codesByMail, hasMail, email, newCode, clearCodesForMember, hello, comeIn, wait, invite, claim, nameInUse, accountOf, allowed }
}
