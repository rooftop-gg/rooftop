import { join } from 'node:path'
import { cleanName, cleanTags } from '../../shared/protocol'
import type { Media } from '../calls/media'
import type { First } from '../counts/steps'
import { roomHash } from '../counts/usage'
import { newKey } from '../place/keys'
import { ownerAccount, setOwner } from '../place/owner'
import { openPlace } from '../place/place'
import { originOf } from '../place/request'
import { openStore, type Store } from '../place/store'
import type { Given, Live } from '../place/types'
import { toPublicAuthMethods } from '../services/auth-methods'
import { firstCall, friendJoined } from '../services/zenhook'
import { cleanPlaceAccess, hostPlaces } from './places'
import type { Host, Hosted } from './types'

/** A place or host namespace among several on one media server: its rooms stay strictly isolated from peer hosts. */
export const prefixMedia = (media: Media, prefix: string): Media => !prefix ? media : ({
  get on() { return media.on },
  get external() { return media.external },
  get words() { return media.words },
  get regions() { return media.regions ?? [] },
  roomName: (room) => (media.roomName ? media.roomName(`${prefix}${room}`) : `${prefix}${room}`),
  pass: (member, room, speak, stream, region, opts) => media.pass(member, `${prefix}${room}`, speak, stream, region, opts),
  activeRegion: (room) => media.activeRegion?.(`${prefix}${room}`),
  release: (room) => media.release?.(`${prefix}${room}`),
  remove: (room, id, region) => media.remove(`${prefix}${room}`, id, region),
  speak: (room, id, on, stream, region) => media.speak(`${prefix}${room}`, id, on, stream, region),
  muteAudio: (room, id, muted, region) => media.muteAudio(`${prefix}${room}`, id, muted, region),
  close: (room, region) => media.close(`${prefix}${room}`, region),
  listRooms: async () => (await media.listRooms()).filter((room) => room.startsWith(prefix)).map((room) => room.slice(prefix.length)),
  listParticipants: (room, region) => media.listParticipants(`${prefix}${room}`, region),
  alive: () => media.alive(),
  nodes: (force) => media.nodes?.(force) ?? Promise.resolve([]),
  target: (rest) => media.target(rest),
  stop: () => undefined,
})

const roomsOf = (media: Media, place: string): Media => prefixMedia(media, `${place}.`)

/** The places this server opens: its own, the one everyone shares, and those people create. */
export const openSpaces = (host: Host) => {
  const { options, dataDir, store, media, mail, file, accountKey, blob, rootAddress, domain, main } = host
  // Global 1-call-per-account invariant: entering a voice room or DM call anywhere immediately
  // evicts any active voice seat held by the same account on another place or in home DM calls.
  const evictVoiceElsewhere = (origin: string, account: string): void => {
    if (origin !== 'root') host.root.evictVoice(account)
    const originFolder = origin.startsWith('place:') ? origin.slice(6) : ''
    const originPlace = originFolder ? (host.hosted?.openByFolder(originFolder) ?? null) : null
    for (const live of host.hosted?.each() ?? []) {
      if (live !== originPlace) live.evictVoice(account)
    }
    if (origin !== 'home') host.home?.evictCall(account)
  }
  /** The place everyone shares: one permanent #Lobby anchor (no AFK); user-created rooms are ephemeral. */
  function shareIt(store: Store): void {
    if (!store.setting('shared')) {
      const seeded = store.channels()
      if (seeded.length === 2 && seeded.some((one) => one.name === 'general') && seeded.some((one) => one.name === 'Lounge')) {
        for (const one of seeded) store.renameChannel(one.id, 'Lobby')
      }
      store.setSetting('shared', '1')
    }
    const existing = store.channels()
    if (!existing.some((one) => one.kind === 'voice' && !one.owner)) {
      if (!existing.some((one) => one.kind === 'text' && one.name.toLowerCase() === 'lobby')) store.createChannel('Lobby', 'text')
      store.createChannel('Lobby', 'voice')
    }
  }
  function deleted(name: string): void {
    if (!host.hosted) return
    const address = `https://${name}.${host.hosted.domain}`
    host.hosted.remove(name)
    host.home?.spaceGone(name)
    if (!options.quiet) console.log(`[rooftop] a place was deleted: ${address}`)
  }
  /** A server led by one of our own accounts: nothing it does is counted, nor told. */
  const ours = (name: string): boolean => host.internal?.has(host.hosted?.cardOf(name)?.owner) ?? false
  function reached(name: string, step: Exclude<First, 'created'>): void {
    if (!host.hosted || ours(name) || !host.steps?.first(name, step) || step === 'entered') return
    const address = `https://${name}.${host.hosted.domain}`
    const called = host.hosted.at(`${name}.${host.hosted.domain}`)?.info().name ?? name
    if (!options.quiet) console.log(`[rooftop] ${step === 'friend' ? 'a friend came into' : 'a first call of two in'} ${address}`)
    ;(step === 'friend' ? friendJoined : firstCall)(called, address, host.steps.got(step), host.steps.got('created'))
  }
  /** The places an account is in, opened from the index, and those open now: never every base on the disk. */
  const placesWith = (account: string): Live[] => (host.hosted ? [host.root, ...host.hosted.withAccount(account)] : [host.root])
  /** The places open now. */
  const openPlaces = (): Live[] => (host.hosted ? [host.root, ...host.hosted.each()] : [host.root])
  const rootShown = (): boolean => !host.hosted || host.root.store.memberCount() > 0
  function placeAt(base: string): Live | null {
    try {
      const name = new URL(base).hostname.toLowerCase()
      return host.hosted && name.endsWith(`.${host.hosted.domain}`) && name !== host.hosted.front ? (host.hosted.at(name) ?? null) : null
    } catch { return null }
  }
  /** A place's address, the way this request came: its scheme and port, under the host's domain. */
  function placeAddress(request: Request, url: URL, name: string): string {
    const at = originOf(request)
    return `${at.slice(0, at.indexOf('://'))}://${name}.${host.hosted!.domain}${url.port ? `:${url.port}` : ''}`
  }
  /** What every place is given, this server's own and those people create. */
  const everyPlace = () => ({
    legacyRoomKeys: options.legacyRoomKeys,
    blob,
    accountKey,
    ...(options.ephemeralMs !== undefined ? { ephemeralMs: options.ephemeralMs } : {}),
    ...(options.voiceGraceMs !== undefined ? { voiceGraceMs: options.voiceGraceMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.afkCheckIntervalMs !== undefined ? { afkCheckIntervalMs: options.afkCheckIntervalMs } : {}),
    ...(options.numbersEveryMs !== undefined ? { numbersEveryMs: options.numbersEveryMs } : {}),
    mail,
    getMail: () => host.mailService.getMailer(),
    getAuthMethods: () => host.accountService?.authMethods() ?? toPublicAuthMethods(host.authMethodsService.current(), Boolean(host.mailService.getMailer() || (process.env.RESEND_API_KEY ?? '').trim() || process.env.ROOFTOP_MAIL_LOG === '1')),
    hasHome: () => Boolean(!domain && host.home),
    isStandalone: () => Boolean(!domain && !options.adminExtension && !process.env.ROOFTOP_ADMIN_EXTENSION?.trim()),
    allowGuest: () => false,
    file,
    report: host.accounts.report,
    isNewReporter: host.accounts.isNewReporter,
    reportMuted: host.accounts.reportMuted,
    ...(options.reportCooldownMs !== undefined ? { reportCooldownMs: options.reportCooldownMs } : {}),
    reportWaitSeconds: host.accounts.reportWaitSeconds,
    reportSame: host.accounts.reportSame,
    barred: host.accounts.barred,
    hiddenFrom: host.accounts.hiddenFrom,
    onSignal: host.accounts.onSignal,
    onProfile: host.accounts.onProfile,
    onArrived: host.accounts.onArrived,
    isStaff: host.accounts.isStaff,
    getUploadMaxBytes: () => host.uploadLimitService.maxBytes(),
    isPlatformOwner: host.accounts.isPlatformOwner,
    hasEarly26: host.accounts.hasEarly26,
    hasO4bBadge: host.accounts.hasO4bBadge,
    hasWerewolfBadge: host.accounts.hasWerewolfBadge,
    isSidRevoked: host.accounts.isSidRevoked,
    stands: host.accounts.stands,
    inspectMember: host.accounts.inspectMember,
    tagged: (account, what) => host.home?.tagged(account, what),
    roomMessage: (accounts, what) => host.home?.roomMessage(accounts, what),
    accountAvatar: host.accounts.accountAvatar,
    accountDisplayName: host.accounts.accountDisplayName,
    accountsTogether: host.accounts.accountsTogether,
    accountOnline: host.accounts.accountOnline,
    accountInvisible: host.accounts.accountInvisible,
    accountStatus: host.accounts.accountStatus,
    accountClient: host.accounts.accountClient,
    ownSound: host.accounts.ownSound,
    roomBanned: host.accounts.roomBanned,
    rating: host.accounts.rating,
    onTelemetry: (event, detail) => { host.steps?.telemetry(event, 'server', detail ?? '') },
    translateEnabled: host.accounts.translateEnabled,
    safety: host.accounts.safety,
  }) satisfies Partial<Given>
  const hubActivity = (account: string, posted: boolean, sid: string | null, ua: string): void => { const u=host.usage; if (u) u.hubActivity(account, posted, Date.now(), u.platformForSession(account, sid, ua)) }
  const metricActivity = (account: string, sid: string | null, ua: string): void => { const u=host.usage; if (u) u.metricActivity(account, u.platformForSession(account, sid, ua)) }
  const metricAction = (scope: string): NonNullable<Given['onMetricAction']> => (account,sid,ua,kind,key) => {const u=host.usage;if(u)u.metricAction(account,u.platformForSession(account,sid,ua),kind,JSON.stringify([scope,key]))}
  /** This server's own place. */
  const hostMedia = () => prefixMedia(media, host.mediaNamespace ? `h:${host.mediaNamespace}:` : '')
  const openRoot = (): Live => openPlace({
    ...everyPlace(),
    data: dataDir,
    store,
    blobNamespace: 'root',
    slug: 'root',
    password: options.password ?? process.env.ROOFTOP_PASSWORD ?? '',
    ...(options.open ? { open: true, ...(!main ? { onHubActivity: hubActivity } : {}) } : {}),
    ...(process.env.ROOFTOP_URL ? { url: process.env.ROOFTOP_URL } : {}),
    media: hostMedia(),
    address: rootAddress,
    accountMood: host.accounts.accountMoodHub,
    onVoiceEntered: (account) => evictVoiceElsewhere('root', account),
    onSeat: host.accounts.seatIn('root'),
    onMetricActivity: metricActivity,
    onMetricSeat: host.accounts.metricSeatIn('root'),
    onMetricAction: metricAction('root'),
    onStream: (room, active) => host.usage?.stream('root', room, active),
  })
  /**
   * Places people create themselves, beside this server's own: each in its folder, each at its
   * own address under one domain, all on this listener, this media server and this mail.
   */
  const openHosted = (): Hosted => {
    const extSub = host.extensionHost && host.extensionHost.endsWith(`.${domain}`)
      ? host.extensionHost.slice(0, -(domain.length + 1))
      : ''
    const extraReserved = extSub && !extSub.includes('.') ? [extSub] : undefined
    return hostPlaces<Live>({
    domain,
    folder: join(dataDir, 'places'),
    most: options.placesMost ?? Number(process.env.ROOFTOP_PLACES_MOST ?? 50),
    mostPerAccount: options.placesPerAccount ?? Number(process.env.ROOFTOP_PLACES_PER_USER ?? 5),
    ...(main ? { main } : {}),
    ...(extraReserved ? { extraReserved } : {}),
    open: (name, folder) => {
      const shared = name === main?.folder
      const store = openStore(folder, { hub: shared })
      if (shared) shareIt(store)
      return openPlace({
        ...everyPlace(),
        data: folder,
        store,
        blobNamespace: `places/${name}`,
        slug: shared ? main.name : name,
        password: '',
        media: roomsOf(hostMedia(), name),
        reached: (step) => reached(name, step),
        onTelemetry: (event, detail) => { if (!ours(name)) host.steps?.telemetry(event, 'server', detail ?? '') },
        byInvitation: true,
        ...(shared ? { open: true, onHubActivity: hubActivity } : { remove: () => deleted(name) }),
        address: `https://${shared ? main.name : name}.${domain}`,
        accountMood: shared ? host.accounts.accountMoodHub : host.accounts.accountMoodRead,
        onVoiceEntered: (account) => evictVoiceElsewhere(`place:${name}`, account),
        onSeat: (account, member, from, to) => { host.accounts.seatIn(name)(account, member, from, to); if (to && account) host.home?.spaceTalked(account, shared ? main.name : name) },
        onStream: (room, active) => host.usage?.stream(name, room, active),
        onMetricActivity: metricActivity,
        onMetricSeat: host.accounts.metricSeatIn(name),
        onMetricAction: metricAction(name),
        onCame: (account) => host.home?.spaceAdded(account, shared ? main.name : name),
        onVisited: (account) => host.home?.spaceEnsure(account, shared ? main.name : name),
        ...(shared ? { hasLeftMain: (account: string) => host.home?.hasLeftMain(account) ?? false } : {}),
        onLeft: (account) => host.home?.spaceDropped(account, shared ? main.name : name),
        onReadOnPhone: (account, room) => host.home?.roomReadOnPhone(account, shared ? main.name : name, room),
        onRoomsCleared: (account, channels, allSpace) => host.home?.roomsCleared(account, `https://${shared ? main.name : name}.${domain}`, channels, allSpace),
        onReadsChanged: (account, reads) => host.home?.spaceSyncUnread(account, shared ? main.name : name, reads, shared ? 'mentions' : 'all'),
        onCardChanged: (listChanged) => { host.hosted?.saveCard(name); if (listChanged) host.home?.spaceChanged(shared ? main.name : name) },
      })
    },
    made: (place, called, meta) => {
      const key = newKey()
      const access = cleanPlaceAccess(meta?.access)
      const placeTags = cleanTags(meta?.tags)
      place.store.setSetting('name', called)
      place.store.setSetting('admin_key', key)
      place.store.setSetting('access_mode', access)
      place.store.setSetting('tags', JSON.stringify(placeTags))
      if (meta?.owner) setOwner(place.store, meta.owner)
      if (meta?.owner && meta?.ownerName) {
        const ownerName = cleanName(meta.ownerName)
        if (ownerName && !place.store.memberOfAccount(meta.owner)) {
          const memberId = crypto.randomUUID()
          place.store.admit(memberId, ownerName, meta.owner)
          place.store.makeAdmin(memberId)
          place.store.setProfileMeta(memberId, { handle: ownerName })
        }
      }
      if (meta?.lang) place.store.seedIn(meta.lang)
      return key
    },
    shut: (place) => place.shut(),
    idle: (place) => place.idle(),
    hasVoice: (place) => place.people().voice > 0,
    members: (place) => place.store.activeMembers().filter((row) => row.account).map((row) => ({ account: row.account!, name: row.name, admin: row.admin, mod: row.mod, left: row.left, joined: row.joined })),
    rooms: (place, spaceFolder) => place.store.channels().map((ch) => roomHash(`place:${spaceFolder}/${ch.id}`)),
    ...(options.spaceIdleMs !== undefined ? { idleMs: options.spaceIdleMs } : {}),
    card: (place) => {
      const info = place.info()
      const owner = ownerAccount(place.store) ?? place.store.members().find((row) => row.admin && row.account && !row.left)?.account ?? null
      // Listed only when said public: a place made before access existed stays off the directory, as it always was.
      return { called: info.name, access: place.store.setting('access_mode') === 'public' ? 'public' : 'private', tags: info.tags ?? [], about: info.about ?? '', owner, members: info.members ?? 0, rooms: info.rooms ?? 0, locked: info.password, shared: !!info.open, ...(info.icon ? { icon: info.icon } : {}), ...(info.banner ? { banner: info.banner } : {}) }
    },
  })
  }

  return { openRoot, openHosted, evictVoiceElsewhere, shareIt, deleted, reached, placesWith, openPlaces, rootShown, placeAt, placeAddress, ours }
}
