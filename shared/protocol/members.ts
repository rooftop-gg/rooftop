/** A member of a place, its roles, and what the admin sees of one. */

import type { VoiceState } from './voice'

export interface Member {
  /** Optional 3:1 image in Home storage. The accent remains the fallback. */
  profileBanner?: string
  id: string
  name: string
  admin: boolean
  /** Named by an admin to keep the place livable: may remove or ban members and delete messages. */
  mod?: boolean
  /** Platform Owner (`owner` in admin_roles) on the shared hub: holds full owner rights in every hub room. */
  platformOwner?: true
  /** Verified Rooftop team member (anti-scam visual badge on all servers; grants zero private-server permissions). */
  rooftopTeam?: true
  /** Built-in AI moderator bot member. */
  bot?: true
  /** Turned away at the door until an admin or a moderator lifts it. */
  banned?: boolean
  /** Moderator-only editable note explaining a server ban (omitted for non-moderators and cleared on unban). */
  banNote?: string
  online: boolean
  /** The status they chose on their account while online, « away » or « busy »: none when simply online. */
  status?: 'away' | 'busy'
  /** Their photo: a file of the server (`/files/<id>`). Without one, they are a colour and their initials. */
  avatar?: string
  /** Short personal status phrase shown under their name on the server (or inherited from their account). */
  mood?: string
  /** Synced primary profile color (#RRGGBB). */
  color?: string
  /** Real account @pseudo when currently displaying an RP alt name (anti-impersonation). */
  handle?: string
  /** ES256-verified canonical account handle (present strictly on authenticated accounts, never guests or mutable nicknames). */
  accountHandle?: string
  /** They came in on a Rooftop account: their name is their pseudo, with a page and ranks on the site. */
  player?: boolean
  /** They left, or were removed: no longer one of the members, and an invitation brings them back. */
  left?: boolean
  /** Permanent Early Adopter '26 profile badge (>= 10 cumulative min in multi-user voice before 2027-01-01T00:00:00Z). */
  early26?: true
  /** Out 4 Blood achievement reward profile badge (unlocked via Rooftop Gaming SDK). */
  o4b?: true
  /** Werewolf achievement reward profile badge (unlocked via Rooftop Gaming SDK). */
  werewolf?: true
  /** Assigned server role IDs (excluding the implicit default `member` role; omitted when empty). */
  roleIds?: string[]
  /** Staff-only app version & platform label (e.g. `v1460 · Linux`, `Web`); omitted for non-staff viewers. */
  clientVersion?: string
  voice?: VoiceState
}

/** A server role with a WoW rarity color, numeric hierarchy position, and 12-bit (+ view) permission mask. */
export interface Role {
  id: string
  name: string
  /** Hex color `#RRGGBB` (WCAG AA on Obsidian). */
  color: string
  /** Optional short badge shown beside the name in chat (e.g. `MOD`, `GUILDE`, max 10 chars). */
  badge?: string
  /** Optional system glyph shown beside the name (`crown` for owner, `shield` for admin). */
  icon?: 'crown' | 'shield' | ''
  /** Higher position outranks lower position. Owner stays top (100), Member stays bottom (0). */
  position: number
  /** When true, online members whose highest role is this one are grouped under their own heading. */
  hoist: boolean
  /** Bitmask of granted `PERM` bits. */
  perms: number
  isDefault?: true
  isSystem?: true
}

/** Per-channel permission override applied to a single role or member (deny wins over allow). */
export interface ChannelOverride {
  targetKind: 'role' | 'member'
  targetId: string
  allow: number
  deny: number
}

/** One recorded @handle change for moderation/audit traceability (`users.view`). */
export interface AdminHandleChange {
  oldHandle: string
  newHandle: string
  at: number
}

/** Staff-only inspection dossier returned for a member or account (`users.view` permission required). */
export interface AdminInspectInfo {
  member?: string
  account: string | null
  name: string
  email?: string | null
  createdAt?: number | null
  seen?: number | null
  joined?: number | null
  location?: string | null
  os?: string | null
  clientVersion?: string | null
  role: string
  permissions?: string[]
  banned: boolean
  shadowbanned: boolean
  shadowbanUntil?: number
  shadowReason?: string
  autoShieldExempt?: boolean
  risk: number
  recent: boolean
  ips: { ip: string; subnet: string; firstSeen: number; lastSeen: number; hits: number }[]
  linkedAlts: {
    account: string
    name: string
    email?: string | null
    createdAt?: number | null
    reasons: string[]
    score: number
    banned: boolean
    shadowbanned: boolean
    recent: boolean
  }[]
  places: { slug: string; name: string; role: 'member' | 'mod' | 'admin' | 'owner'; joined?: number }[]
  handleHistory?: AdminHandleChange[]
  isolations?: { account: string; name: string; reason: string; at: number }[]
  live?: {
    status: string
    voice: string | null
    place: string | null
    screen: boolean
    cam: boolean
    client: string | null
  } | null
  feedbackCount?: number
}
