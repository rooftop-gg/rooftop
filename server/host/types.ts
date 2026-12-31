import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AccountVerifyKey } from '../../shared/account'
import type { AccountService } from '../account/service'
import type { Admin } from '../admin/admin'
import type { openAudioIncidents } from '../admin/audio-incidents'
import type { Asked, openReports } from '../admin/reports'
import type { DecideResult } from './decisions'
import type { Media, MediaRegionConfig } from '../calls/media'
import type { PlaceHostConfig, PlaceHostRouter } from './place-hosts'
import type { Internal } from '../counts/internal'
import type { openSteps } from '../counts/steps'
import type { Usage, UsageOptions } from '../counts/usage'
import type { BlobStore } from '../files/blob'
import type { openHome } from '../home/home'
import type { SupportReplyPayload } from '../home/types'
import type { Store } from '../place/store'
import type { Live } from '../place/types'
import type { openGifs } from '../services/gifs'
import type { AuthMethodsService } from '../services/auth-methods'
import type { UploadLimitService } from '../services/upload-limit'
import type { Mailer, MailService } from '../services/mail'
import type { openPreviews } from '../services/preview'
import type { Push } from '../services/push'
import type { SafetyEngine, SafetyOptions } from '../services/safety'
import type { Translator, TranslatorOptions } from '../services/translate'
import type { openAccounts } from './accounts'
import type { NodeMetrics } from './node-metrics'
import type { openNumbers } from './numbers'
import type { Hosting } from './places'
import type { openSpaces } from './spaces'

/** What a server is started with: what is left out is read from the environment (start.ts). */
export interface Options {
  /** Compatibility fixtures only. A converted store never accepts keys again. */
  legacyRoomKeys?: boolean
  port?: number
  data?: string
  /** Asked at the door; ROOFTOP_PASSWORD when left out. */
  password?: string
  /** The client's files inside a compiled binary: path as served, path as embedded. */
  embedded?: Record<string, string>
  quiet?: boolean
  /** The media server carried inside the server file (a path to it, gzipped), a custom Media (tests), or false for a server without calls. */
  media?: string | false | Media
  /** Optional primary media region id/label (overrides `ROOFTOP_MEDIA_REGION` / `ROOFTOP_MEDIA_REGION_LABEL`). */
  mediaPrimaryRegion?: { id?: string; label?: string }
  /** Optional additional remote LiveKit SFU nodes for per-room voice regions (overrides `ROOFTOP_MEDIA_REGIONS`). */
  mediaRegions?: readonly MediaRegionConfig[]
  /** Optional primary place-host region id/label (overrides `ROOFTOP_PLACE_REGION` / `ROOFTOP_PLACE_REGION_LABEL`). */
  placePrimaryRegion?: { id?: string; label?: string; lat?: number; lon?: number }
  /** Optional remote regional Rooftop place hosts (overrides `ROOFTOP_PLACE_HOSTS`). */
  placeHosts?: readonly PlaceHostConfig[]
  /** Shared server-to-server secret allowing a primary front desk to provision places on this regional host (`ROOFTOP_PLACE_HOST_SECRET`). */
  placeHostSecret?: string
  /** Optional LiveKit room namespace prefix (`h:<ns>:`) when multiple autonomous Rooftop hosts share SFU relays (`ROOFTOP_MEDIA_NAMESPACE`). */
  mediaNamespace?: string
  /** How mail leaves (tests hand their own); ROOFTOP_MAIL_URL when left out. */
  mail?: Mailer
  /** The domain other places are created under; ROOFTOP_PLACES when left out. */
  places?: string
  /** How many of them at most; ROOFTOP_PLACES_MOST when left out, else 50. */
  placesMost?: number
  /** How many active owned servers one account may hold; ROOFTOP_PLACES_PER_USER when left out, else 5 (0 disables). */
  placesPerAccount?: number
  /** How long a space nobody is in stays open before it closes, base and all (10 min); tests set it short. */
  spaceIdleMs?: number
  /** What a program shows to read the numbers; ROOFTOP_PLACES_KEY when left out. */
  placesKey?: string
  /** The key(s) Rooftop accounts' passes are verified with (tests hand their own); ROOFTOP_ACCOUNT_KEY when left out, else built-in keys. */
  accountKey?: AccountVerifyKey
  /** Optional built-in sovereign /account/* service config (false disables, true enables auto-keyed standalone mode, or pass explicit signing key JWK JSON). */
  accountService?: boolean | { signingKey?: string; proxySecret?: string; checkMx?: (domain: string) => Promise<boolean> }
  /** What reaches a phone; by default what this server's settings allow. */
  push?: Push
  /** How long a computer keeps the phone quiet (shared/desk.ts DESK_HOLD), shorter for a test. */
  deskHold?: { locked: number; idle: number }
  /** How long an account stays online after its last front-desk socket closes or across a graceful restart (0 disables grace in tests). */
  presenceGraceMs?: number
  /** Minimum account age in ms before sending cold DM message requests (defaults to 48 h; overridable in tests). */
  dmRequestMinAgeMs?: number
  /** Optional per-game server-to-server secrets for authoritative achievement unlocks (defaults to ROOFTOP_GAME_KEY_<ID>). */
  gameSecrets?: Record<string, string>
  /** Optional external admin extension path or in-process factory (defaults to ROOFTOP_ADMIN_EXTENSION). */
  adminExtension?: string | import('../admin/extension').AdminExtensionFactory
  /** Optional dedicated hostname isolating the admin extension UI/APIs from `/admin` (defaults to ROOFTOP_ADMIN_EXTENSION_HOST). */
  adminExtensionHost?: string
  /** Where the app's own page is served, the one site that may create places from a browser; ROOFTOP_APP_ORIGIN when left out, else the domain of places. */
  appOrigin?: string
  /** Who has which pseudo, for a test: else the account service, at appOrigin. */
  accountNamed?: (name: string) => Promise<string | null>
  /** How often decisions on reports are looked for, in milliseconds (3000). */
  decideEvery?: number
  /** Minimum delay between two distinct reports from the same non-staff reporter, in ms (default 30 000; 0 disables in tests). */
  reportCooldownMs?: number
  /** Where the GIF board's GIFs come from: KLIPY's key and address, ROOFTOP_KLIPY_KEY and ROOFTOP_KLIPY_API when left out. */
  gifs?: { key?: string; api?: string }
  /** The place everyone shares, and the folder of the place it began as; ROOFTOP_MAIN and ROOFTOP_MAIN_FOLDER when left out. */
  main?: string
  mainFolder?: string
  /** Whether the root place is the shared open hub (Hall). */
  open?: boolean
  /** How long an empty ephemeral room stays before closing automatically (default 5 min). */
  ephemeralMs?: number
  /** How long a dropped voice seat stays visible and held in LiveKit before removal (default 20 s). */
  voiceGraceMs?: number
  /** How often the server reconciles LiveKit rooms against authoritative voice state, in ms (default 20 s; 0 disables). */
  reconcileEvery?: number
  /** Injectable wall-clock function (ms) for deterministic AFK inactivity tests; defaults to `Date.now`. */
  now?: () => number
  /** How often to sweep seated voice members for AFK auto-move, in ms (default 15 s; 0 disables background interval). */
  afkCheckIntervalMs?: number
  /** How often the card's numbers may be told again, in ms (default 10 s; 0 never). */
  numbersEveryMs?: number
  /** Optional object storage (S3/R2) adapter; defaults to env config with local-disk fallback. */
  blob?: BlobStore
  /** Who is asked for the 0-5 note after voice: ROOFTOP_RATE_ALWAYS=1 (or rateAlways) asks every time, on test servers only. */
  usage?: UsageOptions
  /** Optional hook invoked when a user replies to Support Rooftop (for integration tests / custom sinks). */
  onSupportReply?: (payload: SupportReplyPayload) => void | Promise<void>
  /** Optional chat translation provider config (defaults to ROOFTOP_TRANSLATE_* / OPENROUTER_API_KEY). */
  translate?: TranslatorOptions
  /** Optional Auto-Guard trust & safety classifier config (defaults to ROOFTOP_SAFETY_* / OPENROUTER_API_KEY). */
  safety?: SafetyOptions
}

/** Where a server keeps everything: the same folder wherever it is started from. */
export const dataFolder = (): string => resolve(process.env.ROOFTOP_DATA || join(homedir(), '.rooftop'))

/** The places people create under this server's domain. */
export type Hosted = Hosting<Live>
/** The friends' side of a server that hosts places. */
export type Home = ReturnType<typeof openHome>

/** Everything one server runs, put together by start.ts in the order it says: what comes later is not there yet for what comes before. */
export interface Host {
  options: Options
  /** Where everything is kept. */
  dataDir: string
  store: Store
  media: Media
  mail: Mailer | null
  mailService: MailService
  authMethodsService: AuthMethodsService
  uploadLimitService: UploadLimitService
  /** One of the client's files. */
  file: (path: string) => Promise<Response | null>
  accountKey: AccountVerifyKey
  accountService: AccountService | null
  /** True when the built-in local `accountService` is the authoritative source of truth for accounts (no external `accountKey` override). */
  authoritativeAccounts: boolean
  /** What people report, for whoever runs the server: kept, said in Zenhook, and decided with `rooftop reports`. */
  reports: ReturnType<typeof openReports>
  /** Carry out a report moderation decision immediately (shared between CLI poller and /api/admin/reports). */
  decideReport?: (id: number, asked: Asked) => DecideResult
  blob: BlobStore
  /** The address people open, when it was given ('' when not). */
  rootAddress: string
  /** The domain places are created under ('' on a server that hosts none). */
  domain: string
  /** Where the app's own page is served, and the sites whose pages may create a place. */
  appOrigin: string
  /** Optional dedicated hostname serving the admin extension at `/` while `/admin` stays pure server admin (`''` when unset). */
  extensionHost: string
  allowedOrigins: Set<string>
  /** The place everyone shares, by its name and its folder. */
  main: { name: string; folder: string } | undefined
  numbersKey: string
  /** Our own accounts, that count nowhere; null on a server that counts nothing. */
  internal: Internal | null
  /** Who is in voice, where and with whom, on a server that hosts places: written as it happens (usage.db). */
  usage: Usage | null
  /** How far people get, from the product's page to a call of two: counted, and said where it matters. */
  steps: ReturnType<typeof openSteps> | null
  gifs: ReturnType<typeof openGifs>
  previews: ReturnType<typeof openPreviews>
  translator: Translator
  safety: SafetyEngine
  audioIncidents: ReturnType<typeof openAudioIncidents>
  /** Optional multi-region place host router (null on single-place standalone servers). */
  placeHosts: PlaceHostRouter | null
  /** Shared secret enabling authenticated `/api/internal/places` provisioning on regional hosts. */
  placeHostSecret: string
  /** LiveKit room namespace for this host (`''` on primary/standalone, `<domain>` on autonomous regional hosts sharing SFUs). */
  mediaNamespace: string
  /** This server's own place. */
  root: Live
  hosted: Hosted | null
  /** Friends and what they write: one person, whatever servers they are on. */
  home: Home | null
  admin: Admin
  accounts: ReturnType<typeof openAccounts>
  spaces: ReturnType<typeof openSpaces>
  numbers: ReturnType<typeof openNumbers>
  nodeMetrics: NodeMetrics
}
