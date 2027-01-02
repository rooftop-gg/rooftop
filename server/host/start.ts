import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ACCOUNT_KEYS, type AccountVerifyKey, type PublicKeyJwk } from '../../shared/account'
import { openAccountService } from '../account/service'
import { openAudioIncidents } from '../admin/audio-incidents'
import { openReports } from '../admin/reports'
import { startMedia } from '../calls/media'
import { openInternal } from '../counts/internal'
import { openSteps } from '../counts/steps'
import { openUsage } from '../counts/usage'
import { openBlobStore } from '../files/blob'
import { startCutWatch, stopCutWatch } from './cut-watch'
import { checkScanAtStart, stopScanWatch } from '../files/scan-watch'
import { newKey } from '../place/keys'
import { openStore, seedLang } from '../place/store'
import { openGifs } from '../services/gifs'
import { openAuthMethodsService } from '../services/auth-methods'
import { openUploadLimitService } from '../services/upload-limit'
import { openMailService } from '../services/mail'
import { openPreviews } from '../services/preview'
import { openSafety } from '../services/safety'
import { openTranslator } from '../services/translate'
import { serverError } from '../services/zenhook'
import { openAccounts } from './accounts'
import { clientFiles } from './client'
import { openDaily } from './daily'
import { openDecisions } from './decisions'
import { openDesk } from './desk'
import { forgetFeedback, keepGoodbye, toOffice } from './feedback'
import { listen } from './listen'
import { openNodeMetrics } from './node-metrics'
import { openNumbers } from './numbers'
import { openOffice } from './office'
import { openPlaceHostRouter } from './place-hosts'
import { openReconciler } from './reconcile'
import { openSpaces } from './spaces'
import { dataFolder, type Host, type Options } from './types'

/**
 * The server: one port, one SQLite file.
 *
 * It serves the web client, keeps the channels and what is written in them, says who is in which
 * voice channel, and hands out the passes for calls. The calls themselves go through a media
 * server it starts beside itself (media.ts).
 *
 *   PORT                  4300
 *   HOST                  0.0.0.0; 127.0.0.1 keeps it to this machine
 *   ROOFTOP_DATA            ~/.rooftop, where rooftop.db and the pictures (files/) live
 *   ROOFTOP_URL             the address people open: for the links printed at start and in an invitation
 *   ROOFTOP_PASSWORD        asked at the door when set
 *   ROOFTOP_TLS_CERT/_KEY   serve https itself (else put a proxy in front: browsers give a
 *                         microphone to https pages only)
 *   ROOFTOP_MEDIA_*         the media server: its ports, its address, or one that runs elsewhere
 *                         (media.ts)
 *   ROOFTOP_MAIL_URL, _FROM how mail leaves, for accounts by email (mail.ts)
 *   ROOFTOP_PLACES          a domain: this server then also hosts the places people create under
 *                         it, each at its own address (places.ts)
 *   ROOFTOP_PLACES_KEY      what a program shows to read how far people got (/api/numbers)
 */
export function start(options: Options = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 4300)
  const dataDir = options.data ?? dataFolder()
  const store = openStore(dataDir, { hub: !!options.open })
  if (!options.open && process.env.ROOFTOP_LANG) store.seedIn(seedLang(process.env.ROOFTOP_LANG))
  const mailService = openMailService(store, options.mail)
  const mail = mailService.getMailer()
  const domain = (options.places ?? process.env.ROOFTOP_PLACES ?? '').toLowerCase()
  const authMethodsService = openAuthMethodsService(store, !domain)
  const uploadLimitService = openUploadLimitService(store)
  const media = typeof options.media === 'object' && options.media !== null
    ? options.media
    : startMedia({
        data: dataDir,
        store,
        ...(typeof options.media === 'string' ? { carried: options.media } : {}),
        off: options.media === false,
        quiet: options.quiet,
        ...(options.mediaPrimaryRegion ? { primaryRegion: options.mediaPrimaryRegion } : {}),
        ...(options.mediaRegions ? { regions: options.mediaRegions } : {}),
      })
  const file = clientFiles(options.embedded)
  const reports = openReports(dataDir)
  const blob = options.blob ?? openBlobStore()
  const rootAddress = process.env.ROOFTOP_URL?.replace(/\/$/, '') ?? ''
  const mainName = (options.main ?? process.env.ROOFTOP_MAIN ?? '').toLowerCase()
  const main = mainName ? { name: mainName, folder: (options.mainFolder ?? process.env.ROOFTOP_MAIN_FOLDER ?? mainName).toLowerCase() } : undefined
  const appOrigin = options.appOrigin ?? process.env.ROOFTOP_APP_ORIGIN ?? (domain ? `https://${domain}` : rootAddress)
  const extensionHost = (options.adminExtensionHost ?? process.env.ROOFTOP_ADMIN_EXTENSION_HOST ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
  const allowedOrigins = new Set([
    ...(appOrigin ? [appOrigin] : []),
    ...(domain === 'rooftop.gg' ? ['https://rooftop.gg'] : []),
    ...(extensionHost ? [`https://${extensionHost}`] : []),
  ])
  const envAccountKey = process.env.ROOFTOP_ACCOUNT_KEY ? JSON.parse(process.env.ROOFTOP_ACCOUNT_KEY) as AccountVerifyKey : null
  const placeHostSecret = (options.placeHostSecret ?? process.env.ROOFTOP_PLACE_HOST_SECRET ?? '').trim()
  const isFirstPartyRooftopDomain = domain === 'rooftop.gg' || domain.endsWith('.rooftop.gg')
  const hasRemotePlaceHosts = Boolean(options.placeHosts ?? process.env.ROOFTOP_PLACE_HOSTS)
  // Autonomous regional place hosts accept S2S place provisioning from a primary front desk and verify
  // the primary's account passes asymmetrically; they must never auto-generate a conflicting local key.
  const isRegionalPlaceHost = Boolean(domain && placeHostSecret && !hasRemotePlaceHosts)
  // Only hosted rooftop.gg (including first-party regional subdomains like ap.rooftop.gg, or explicit
  // ROOFTOP_TRUST_ROOFTOP_GG=1) trusts the production rooftop.gg keyring by default.
  // Self-hosted servers with ROOFTOP_ACCOUNTS=0 and no ROOFTOP_ACCOUNT_KEY fail closed (empty verify keyring).
  const trustHostedKeys = isFirstPartyRooftopDomain || process.env.ROOFTOP_TRUST_ROOFTOP_GG === '1'
  const baseKeys: PublicKeyJwk[] = options.accountKey
    ? (Array.isArray(options.accountKey) ? [...options.accountKey] : [options.accountKey as PublicKeyJwk])
    : envAccountKey
      ? (Array.isArray(envAccountKey) ? [...envAccountKey] : [envAccountKey as PublicKeyJwk])
      : trustHostedKeys
        ? [...ACCOUNT_KEYS]
        : []
  const accountKey: AccountVerifyKey = baseKeys

  const host = { options, dataDir, store, media, mail, mailService, authMethodsService, uploadLimitService, file, accountKey, reports, blob, rootAddress, domain, appOrigin, extensionHost, allowedOrigins, main } as Host
  const internal = host.internal = domain ? openInternal(join(dataDir, 'places')) : null
  const acctOpt = options.accountService
  const externalAccounts = Boolean(options.accountKey || envAccountKey)
  const accountService = host.accountService = acctOpt === false
    ? null
    : openAccountService({
        dataDir,
        signingKey: typeof acctOpt === 'object' ? (acctOpt.signingKey ?? process.env.ROOFTOP_ACCOUNT_SIGNING_KEY) : process.env.ROOFTOP_ACCOUNT_SIGNING_KEY,
        autoGenerateKey: acctOpt === true || typeof acctOpt === 'object' || (acctOpt === undefined && (process.env.ROOFTOP_ACCOUNTS === '1' || (!externalAccounts && !isRegionalPlaceHost && process.env.ROOFTOP_ACCOUNTS !== '0'))),
        proxySecret: typeof acctOpt === 'object' ? acctOpt.proxySecret : process.env.ROOFTOP_ACCOUNT_PROXY_SECRET,
        domain,
        appOrigin,
        allowedOrigins,
        mail,
        getMail: () => mailService.getMailer(),
        hasAdminSmtp: () => mailService.status().source === 'admin',
        getAuthMethods: () => authMethodsService.current(),
        checkMx: typeof acctOpt === 'object' ? acctOpt.checkMx : undefined,
        includeLegacyJwks: domain === 'rooftop.gg',
        isOwner: (id) => Boolean(host.admin && host.admin.effectiveRole(id) === 'owner' && host.admin.hasPermission(id, 'users.view')),
        isStaff: (id) => host.admin?.hasPermission(id, 'users.view') ?? false,
        ...(internal ? { internal } : {}),
        adminOpen: (request, id, recent) => host.admin?.isOpen(request, id, recent) ?? false,
        onSessionRevoked: (id, opts) => {
          host.admin?.beatPages().catch((err: unknown) => console.error('[rooftop] admin pages were not cut:', err))
          if (host.home) {
            host.home.revokeSession(id, opts)
          } else if (opts.sid) {
            host.root.kickSession(id, opts.sid)
            for (const live of host.hosted?.each() ?? []) live.kickSession(id, opts.sid)
          } else {
            const keep = opts.all ? null : (opts.keepSid ?? null)
            host.root.kickOtherSessions(id, keep)
            for (const live of host.hosted?.each() ?? []) live.kickOtherSessions(id, keep)
          }
        },
        onSessionCreated: (id, sid) => {
          host.home?.allowSession(id, sid)
        },
        onAccountDeleted: (id) => {
          const errs: string[] = []
          const runStep = (step: string, fn: () => void) => {
            try { fn() } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              console.error(`[rooftop] account delete cleanup failed (${step}, ${id}):`, msg)
              errs.push(`${step}: ${msg}`)
            }
          }
          for (const live of host.spaces.placesWith(id)) runStep(`place:${live.slug}`, () => live.forgetAccount(id))
          runStep('home', () => host.home?.forget(id))
          runStep('admin', () => host.admin?.forgetAccount(id))
          runStep('usage', () => host.usage?.forget(id))
          runStep('feedback', () => forgetFeedback(dataDir, id))
          runStep('audioIncidents', () => host.audioIncidents.forget(id))
          if (errs.length > 0) throw new Error(errs.join('; '))
        },
        goodbyeContext: (id) => {
          const spaces = host.home?.spacesOf(id) ?? []
          const friends = host.home?.friendsOf(id) ?? []
          const client = host.home?.clientOf(id) ?? ''
          const audioIncidents = host.audioIncidents?.kindsForAccount(id) ?? []
          return {
            spaces: spaces.length,
            friends: friends.length,
            hadVoice: spaces.some((s) => s.talked > 0),
            ...(client ? { client } : {}),
            ...(audioIncidents.length ? { audioIncidents } : {}),
          }
        },
        onGoodbye: (report) => keepGoodbye(host, report, rootAddress || (host.hosted ? `https://${host.hosted.front}` : '')),
      })
  host.authoritativeAccounts = Boolean(accountService && !externalAccounts)
  if (accountService) {
    // Sovereign self-hosted servers running their own built-in account service trust ONLY their own signing key
    // (preventing third-party hosted passes from impersonating local handles). Hosted `rooftop.gg` retains the
    // legacy cutover key alongside the new signing key unless an explicit `options.accountKey` / `ROOFTOP_ACCOUNT_KEY` overrides it.
    const explicitKeyConfigured = Boolean(options.accountKey || envAccountKey)
    if (!explicitKeyConfigured && !isFirstPartyRooftopDomain) {
      host.accountKey = [accountService.publicKey]
    } else if (!baseKeys.some((k) => k.x === accountService.publicKey.x && k.y === accountService.publicKey.y)) {
      host.accountKey = [accountService.publicKey, ...baseKeys]
    }
  } else if (isRegionalPlaceHost && baseKeys.length === 0 && !options.quiet) {
    console.warn(`[rooftop] regional place host (${domain}) has no ROOFTOP_ACCOUNT_KEY configured; incoming account passes will be refused.`)
  }
  host.safety = openSafety({ ...options.safety, onLlmError: (err) => { void serverError('safety_llm', err) } })
  host.placeHostSecret = placeHostSecret
  host.placeHosts = domain
    ? openPlaceHostRouter({
        primary: {
          id: options.placePrimaryRegion?.id ?? process.env.ROOFTOP_PLACE_REGION ?? process.env.ROOFTOP_MEDIA_REGION,
          label: options.placePrimaryRegion?.label ?? process.env.ROOFTOP_PLACE_REGION_LABEL ?? process.env.ROOFTOP_MEDIA_REGION_LABEL,
          domain,
          ...(options.placePrimaryRegion?.lat !== undefined && options.placePrimaryRegion?.lon !== undefined
            ? { lat: options.placePrimaryRegion.lat, lon: options.placePrimaryRegion.lon }
            : {}),
        },
        remotes: options.placeHosts ?? process.env.ROOFTOP_PLACE_HOSTS,
        quiet: options.quiet,
      })
    : null
  const explicitNs = (options.mediaNamespace ?? process.env.ROOFTOP_MEDIA_NAMESPACE ?? '').trim().toLowerCase().replace(/[^a-z0-9.-]/g, '').slice(0, 64)
  // Autonomous regional hosts (serving S2S places without managing remote hosts) automatically namespace
  // their LiveKit rooms (`h:<domain>:`) so multiple hosts sharing regional SFUs never evict each other's calls.
  host.mediaNamespace = explicitNs || (domain && host.placeHostSecret && (!host.placeHosts || host.placeHosts.remotes.length === 0) ? domain : '')
  host.accounts = openAccounts(host)
  host.spaces = openSpaces(host)
  const { syncEarly26 } = host.accounts
  const root = host.root = host.spaces.openRoot()

  const usage = host.usage = domain ? openUsage(join(dataDir, 'places'), Date.now(), { ...(process.env.ROOFTOP_RATE_ALWAYS === '1' ? { rateAlways: true } : {}), ...(internal ? { internal: internal.has } : {}), ...options.usage }) : null
  /** An account said to be ours since the last look: what it left in the numbers before goes too. */
  const uncounted = new Set<string>()
  const uncount = (): void => {
    for (const id of internal?.ids() ?? []) {
      if (uncounted.has(id)) continue
      uncounted.add(id)
      usage?.forget(id)
      host.home?.uncount(id)
      for (const one of host.hosted?.listed() ?? []) if (one.card.owner === id) host.steps?.forget(one.name)
    }
  }
  const usageTick = usage ? setInterval(() => {
    usage.tick()
    uncount()
    if (usage.hasTogetherRoom()) syncEarly26()
  }, 60_000) : null
  usageTick?.unref()
  host.numbersKey = options.placesKey ?? process.env.ROOFTOP_PLACES_KEY ?? ''
  // KLIPY failing says so in the errors channel, once an hour at most: the GIF board shows nothing meanwhile.
  let gifsFailedAt = 0
  host.gifs = openGifs({ ...options.gifs, failed: (why) => { if (Date.now() - gifsFailedAt < 3_600_000) return; gifsFailedAt = Date.now(); void serverError('gifs', new Error(why)) } })
  host.previews = openPreviews()
  const translator = host.translator = openTranslator({ dir: dataDir, ...options.translate, onUsage: (kind) => steps?.telemetry('ux_translate', 'server', kind) })

  const hosted = host.hosted = domain ? host.spaces.openHosted() : null
  const steps = host.steps = hosted ? openSteps(join(dataDir, 'places')) : null
  if (hosted) {
    // Cleanup of the retired temporary guest room folder on boot (uploads were never permitted there).
    const legacyGuestDir = join(dataDir, 'guest')
    try { if (existsSync(legacyGuestDir)) rmSync(legacyGuestDir, { recursive: true, force: true }) } catch (err) { console.warn('[rooftop] could not remove retired guest dir:', err instanceof Error ? err.message : err) }
  }
  const home = host.home = (hosted || accountService) ? openDesk(host, hosted) : null
  host.audioIncidents = openAudioIncidents({ forward: ({ token, item }) => { host.admin?.extension?.onFeedback?.(toOffice({ token, url: '', shotUrls: [], item })) } })
  const admin = host.admin = openOffice(host)
  uncount()
  host.accounts.syncEarly26(Date.now(), true)
  accountService?.flushPendingDeletes()
  if (host.authoritativeAccounts && accountService && home && accountService.totalUserCount() > 0) {
    // Clean up zombie rows in `home.people` / places left behind by accounts deleted before `onAccountDeleted` existed.
    let purgedOrphans = 0
    for (const person of home.listPeople()) {
      if (accountService.hasAccount(person.account)) continue
      for (const live of host.spaces.placesWith(person.account)) {
        live.purgeAccountKeepMessages(person.account)
        if (live !== root) hosted?.saveCard(live.slug)
      }
      home.purgeAccountKeepNotes(person.account)
      host.admin?.forgetAccount(person.account)
      purgedOrphans += 1
    }
    if (purgedOrphans > 0 && !options.quiet) {
      console.log(`[rooftop] reconciled ${purgedOrphans} orphaned home account(s) absent from accounts.db`)
    }
  }
  const daily = openDaily(host)
  const decisions = openDecisions(host)
  host.decideReport = decisions.decideNow
  const numbers = host.numbers = openNumbers(host)
  const nodeMetrics = host.nodeMetrics = openNodeMetrics(host)
  const { server, secure } = listen(host, port)
  void checkScanAtStart(dataDir)
  startCutWatch(dataDir)

  const address = process.env.ROOFTOP_URL?.replace(/\/$/, '') ?? `${secure ? 'https' : 'http'}://localhost:${server.port}`
  let pendingAdminKey = ''
  let pendingAdminKeyFromEnv = false
  if (!store.hasAdmin()) {
    const envAdminKey = (process.env.ROOFTOP_ADMIN_KEY ?? '').trim()
    let adminKey = store.setting('admin_key')
    if (!adminKey) {
      adminKey = envAdminKey.length >= 16 ? envAdminKey : newKey()
      store.setSetting('admin_key', adminKey)
    }
    pendingAdminKey = adminKey
    pendingAdminKeyFromEnv = envAdminKey.length >= 16 && adminKey === envAdminKey
  }
  if (!options.quiet) {
    console.log(`\n  ${root.info().name}\n  ${address}\n  Kept in ${dataDir}\n  ${media.words}\n`)
    if (hosted) console.log(`  People create their own places at ${hosted.front}: ${hosted.count()} so far, ${hosted.most} at most.\n`)
    if (pendingAdminKey) {
      if (pendingAdminKeyFromEnv) {
        console.log(`  Nobody runs this server yet. Claim ownership using the configured ROOFTOP_ADMIN_KEY at ${address}/#owner=<key>\n`)
      } else {
        console.log(`  Nobody runs this server yet. Open this link to become its owner:\n  ${address}/#owner=${pendingAdminKey}\n`)
      }
    }
  }

  const { reconcileMedia, reconciler } = openReconciler(host)

  return {
    port: server.port ?? port,
    address,
    store,
    media,
    reconcileMedia,
    /** How far people got, on a server that hosts places. */
    numbers: () => steps?.report(host.spaces.ours) ?? null,
    /** The spaces open now, by the name in their address. */
    openSpaces: (): string[] => hosted?.each().map((live) => live.slug) ?? [],
    /** What /api/numbers says of the machine now (E5). */
    liveNumbers: () => numbers.liveNumbers(),
    usage,
    reports,
    admin,
    checkAfk: (): number => root.checkAfk(),
    checkEvents: (): number => root.checkEvents(),
    announceReboot: (seconds = 10, reason?: string): { at: number; seconds: number; notified: number } => {
      const secs = Math.max(1, Math.min(60, Math.round(seconds)))
      const at = Date.now() + secs * 1000
      let notified = 0
      for (const live of host.spaces.openPlaces()) notified += live.announceReboot(at, secs, reason)
      if (home) notified += home.announceReboot(at, secs, reason)
      return { at, seconds: secs, notified }
    },
    stop: async (): Promise<void> => {
      const asked = performance.now()
      // The door first: closing the places holds everything for seconds, and whoever came back meanwhile was let in, then
      // cut. Refused, they are kept waiting by the proxy, or try again, and the next server is the one that answers.
      void server.stop()
      stopScanWatch()
      stopCutWatch()
      clearInterval(numbers.lagging)
      nodeMetrics.stop()
      if (daily) clearInterval(daily)
      if (reconciler) clearInterval(reconciler)
      clearInterval(decisions.timer)
      const parts: string[] = []
      const timed = (name: string, close: () => void): void => {
        const from = performance.now()
        close()
        parts.push(`${name} ${Math.round(performance.now() - from)}`)
      }
      timed('root', () => root.shut())
      timed('home', () => home?.shut())
      timed('places', () => hosted?.stop())
      media.stop()
      await server.stop(true)
      steps?.close()
      if (usageTick) clearInterval(usageTick)
      usage?.close()
      internal?.close()
      reports.close()
      admin.close()
      accountService?.close()
      translator.close()
      const took = Math.round(performance.now() - asked)
      if (took >= 500) console.log(`[rooftop] stopped in ${took} ms (${parts.join(', ')})`)
    },
  }
}
