
import { databasePart } from './store/database'
import { membersPart } from './store/members'
import { roomsPart } from './store/rooms'
import { moderationPart } from './store/moderation'
import { rolesPart } from './store/roles'
import { layoutPart } from './store/layout'
import { separationPart } from './store/separation'
import { filesPart } from './store/files'
import { messagesPart } from './store/messages'
import { webhooksPart } from './store/webhooks'
import { historyPart } from './store/history'
import { forgettingPart } from './store/forgetting'
import { feedPart } from './store/feed'
import { emojisPart } from './store/emojis'
import { eventsPart } from './store/events'

export interface WebhookRow {
  id: string
  channel: string
  name: string
  color: string
  avatar: string | null
  tokenHash: string
  tokenHint: string
  githubSecretEnc: string | null
  enabled: boolean
  createdBy: string
  createdAt: number
  lastUsedAt: number | null
  messageCount: number
}

/** A member as the server keeps them: a key's id and the name they chose. */
export interface MemberRow {
  id: string
  name: string
  admin: boolean
  mod: boolean
  banned: boolean
  /** Optional moderator-editable note attached to a banned member (cleared on unban). */
  banNote: string | null
  avatar: string | null
  /** Server-local status phrase override: null inherits the account phrase, empty string clears it locally. */
  mood: string | null
  /** Optional active alt avatar override (32-hex file id or preset:N) when different from canonical avatar. */
  personaAvatar: string | null
  /** Synced primary profile color (#RRGGBB). */
  color: string | null
  /** Real account @pseudo preserved when displaying an alt name. */
  handle: string | null
  /** The Rooftop account tied to this member, if any. */
  account: string | null
  /** Came in on a Rooftop account. */
  player: boolean
  /** Left, or was removed: their words keep their name, but they are no longer one of the members. */
  left: boolean
  /** Timestamp (ms) when this member first joined this place. */
  joined: number
}

export type Store = ReturnType<typeof openStore>

/**
 * The languages Rooftop speaks, and the names a new server's first categories and channels get in each.
 * The voice one is never named like the text one, so nobody takes one for the other in the list.
 */
export const SEED_WORDS = {
  fr: { textCategory: 'Salons texte', voiceCategory: 'Salons vocaux', text: 'général', voice: 'Vocal général' },
  en: { textCategory: 'Text channels', voiceCategory: 'Voice channels', text: 'general', voice: 'General voice' },
} as const
export type SeedLang = keyof typeof SEED_WORDS
/** What a creator asked in, as one of those languages: French unless said English. */
export const seedLang = (value: unknown): SeedLang => (value === 'en' ? 'en' : 'fr')

/**
 * Everything the server keeps, in one SQLite file (`rooftop.db` in the data folder): its name,
 * the channels, the members and what was written. Pictures are files beside it (`files/`), known
 * here by their id. Voice is never stored.
 */
/** `hub` for the place everyone shares: it starts as it always did, « general » and « Lounge », never a new server's categories. */
export function openStore(dir: string, { hub = false }: { hub?: boolean } = {}) {
  const {
    db, webhookKey, LEGACY_MODBOT_ID, readsPostJoinAt, settingRev, setting, setSetting,
  } = databasePart(dir)
  const {
    member, members, activeMembers, activeMarks, bannedMembers, memberCount, voiceRoomCount, admit, rename, setNamed, named, setLocalNamed, localNamed,
    handleExp, setHandleExp, setAvatar, setPersonaAvatar, setProfileMeta, setMood, setMod, setBanned, setBanNote, bannedBy,
    setLeft, makeAdmin, setAdmin, reconcileSingleOwner, transferOwnership, emailOf, emailSidOf, memberByEmail, setEmail, clearEmailForSid, clearOtherEmail, memberOfAccount,
    accountOfMember, tieAccount, accountNamed, hasAdmin, adminAccounts, passkey, passkeysOf, addPasskey, usedPasskey,
    removePasskey, removePasskeysForSid, removeOtherPasskeys, deviceMember, localDeviceLink, isLocalLinkedDevice, linkDevice, removeDevice, removeDevicesForSid, removeOtherDevices,
  } = membersPart(db, { LEGACY_MODBOT_ID, setting, setSetting })
  const {
    roomMods, roomBans, roomKeys, roomKeyAt, newRoomInviteCode, channels, channel, setEphemeral, setTopic,
    setReadonly, mirrorAccess, setAccess, rotateRoomKey, grantRoomKey, revokeRoomKey, transferRoomKeys, setNoInvite,
    setMuteOnJoin, setMicLocked, setModKickOnly, setBitrate, setTag, addPin, removePin, setImage, setRoomBg, setRoomBanner,
    setStylePolicy,
  } = roomsPart(db)
  const {
    addModLog, modLog, modLogAll, roomReportsToday, lastRoomReportAt, hasOpenRoomReport, addRoomReport, roomReports, roomReport, openReportCounts, closeRoomReports,
    setPause, clearPause, pauseOf, pauses, setRoomOwner, setRoomMod, isRoomMod, setRoomBanned, roomBanBy,
    roomBanners, isRoomBanned, setRoomTags, antiNukeFreezeOf, setAntiNukeFreeze, clearAntiNukeFreeze,
  } = moderationPart(db)
  const {
    roles, role, createRole, updateRole, deleteRole, reorderRoles, memberRoles, allMemberRoles, membersWithRole,
    setMemberRoles, channelOverrides, allChannelOverrides, setChannelOverride, clearChannelOverride,
  } = rolesPart(db, { mirrorAccess })
  const {
    createChannel, categories, category, createCategory, renameCategory, deleteCategory, reorderCategories,
    setChannelCategory, cloneChannel, renameChannel, reorderChannels, deleteChannel,
  } = layoutPart(db, {
    channel, mirrorAccess, newRoomInviteCode, channelOverrides, setChannelOverride,
  })
  const { setTextId, atOnce, textIdOf, separateVoiceText } = separationPart(db, hub, {
    mirrorAccess, newRoomInviteCode, modLog, deleteChannel,
  })
  const { file, addFile, shownFile, letGoFile, totalFileBytes, memberFileBytesSince } = filesPart(db)
  const { reactionsOf, toMessages, read, message, write, react } = messagesPart(db)
  const {
    webhook, webhooks, webhookAvatarsFor, moveRoomWebhooks, webhookCount, createWebhook, updateWebhook,
    rotateWebhook, deleteWebhook, webhookGithubSecret, writeWebhookMessage, editWebhookMessage,
    deleteWebhookMessage,
  } = webhooksPart(db, { webhookKey, message })
  const {
    sentAs, writtenByOthers, writtenIn, history, historyAround, historyAfter, threadsFor, search, latestIn, latestAtOrBefore,
    recordRoomVisitor, roomVisitorIds, allRoomVisitors, readUpTo, setReadUpTo, writtenAfter, edit, saidSince,
    lastSaid, messagesByAuthor, seen, setSeen,
  } = historyPart(db, { LEGACY_MODBOT_ID, message, read, toMessages })
  const { recordUnsaid, recentUnsaid, unsay, forgetMember, anonymizeMember } = forgettingPart(db, { LEGACY_MODBOT_ID, setSetting, shownFile })
  const { latestChannelCandidates } = feedPart(db)
  const {
    customEmojis, customEmojiByName, customEmojiCount, addCustomEmoji, deleteCustomEmoji,
  } = emojisPart(db)
  const {
    events, event, eventCount, createEvent, updateEvent, deleteEvent, setEventRsvp,
    calendarTokenFor, memberForCalendarToken, hasReminderSent, markReminderSent,
  } = eventsPart(db)

  // A new server is not an empty one: a place to write and a place to talk, each in its category,
  // so they and the voice rooms its managers make next belong to the server. Named in French, in its
  // creator's language once it is made (seedIn).
  if (hub && channels().length === 0 && setting('seeded') === null) {
    createChannel('general', 'text')
    createChannel('Lounge', 'voice')
    setSetting('seeded', '1')
  }
  if (channels().length === 0 && setting('seeded') === null) {
    const words = SEED_WORDS.fr
    const textCat = createCategory(words.textCategory)
    const voiceCat = createCategory(words.voiceCategory)
    createChannel(words.text, 'text', undefined, { categoryId: textCat.id })
    createChannel(words.voice, 'voice', undefined, { categoryId: voiceCat.id })
    setSetting('seeded', '1')
  }
  /** A new server's first categories and channels, said in its creator's language: only what still has its seeded name. */
  const seedIn = (lang: SeedLang): void => {
    if (lang === 'fr') return
    const from = SEED_WORDS.fr
    const to = SEED_WORDS[lang]
    for (const one of categories()) {
      if (one.name === from.textCategory) renameCategory(one.id, to.textCategory)
      else if (one.name === from.voiceCategory) renameCategory(one.id, to.voiceCategory)
    }
    for (const one of channels()) {
      if (one.kind === 'text' && one.name === from.text) renameChannel(one.id, to.text)
      else if (one.kind === 'voice' && one.name === from.voice) {
        renameChannel(one.id, to.voice)
      }
    }
  }
  if (setting('name') === null) setSetting('name', 'My server')
  // Enforce the single-owner invariant on every startup so legacy or duplicated owner rows collapse cleanly to one owner.
  reconcileSingleOwner()

  return {
    db,
    setting, setSetting, settingRev,
    member, members, activeMembers, activeMarks, bannedMembers, memberCount, voiceRoomCount, admit, rename, setNamed, named, setLocalNamed, localNamed, handleExp, setHandleExp, setAvatar, setPersonaAvatar, setProfileMeta, setMood, setMod, setBanned, setBanNote, bannedBy, setLeft, makeAdmin, setAdmin, reconcileSingleOwner, transferOwnership, hasAdmin, adminAccounts,
    roles, role, createRole, updateRole, deleteRole, reorderRoles, memberRoles, allMemberRoles, membersWithRole, setMemberRoles, channelOverrides, allChannelOverrides, setChannelOverride, clearChannelOverride,
    passkey, passkeysOf, addPasskey, usedPasskey, removePasskey, removePasskeysForSid, removeOtherPasskeys, deviceMember, localDeviceLink, isLocalLinkedDevice, linkDevice, removeDevice, removeDevicesForSid, removeOtherDevices,
    emailOf, emailSidOf, memberByEmail, setEmail, clearEmailForSid, clearOtherEmail,
    memberOfAccount, accountOfMember, tieAccount, accountNamed,
    channels, channel, createChannel, renameChannel, reorderChannels, deleteChannel, setChannelCategory, cloneChannel,
    categories, category, createCategory, renameCategory, deleteCategory, reorderCategories, seedIn,
    setEphemeral, setTopic, setRoomTags,
    setReadonly, setNoInvite, setAccess, rotateRoomKey, grantRoomKey, revokeRoomKey, transferRoomKeys, roomKeys, roomKeyAt, setMuteOnJoin, setMicLocked, setModKickOnly, setBitrate, setTag, setImage, setRoomBg, setRoomBanner, setStylePolicy, addModLog, modLog, modLogAll, roomReportsToday, lastRoomReportAt, hasOpenRoomReport, addRoomReport, roomReports, roomReport, openReportCounts, closeRoomReports, setPause, clearPause, pauseOf, pauses, antiNukeFreezeOf, setAntiNukeFreeze, clearAntiNukeFreeze, addPin, removePin, atOnce, setTextId, textIdOf, separateVoiceText, setRoomOwner, roomMods, setRoomMod, isRoomMod, roomBans, setRoomBanned, roomBanBy, roomBanners, isRoomBanned, recordRoomVisitor, roomVisitorIds, allRoomVisitors,
    file, addFile, letGoFile, totalFileBytes, memberFileBytesSince,
    message, write, latestChannelCandidates, sentAs, edit, history, historyAround, historyAfter, threadsFor, search, latestIn, latestAtOrBefore, readsPostJoinAt: () => readsPostJoinAt, readUpTo, setReadUpTo, writtenAfter, writtenByOthers, writtenIn, react, reactionsOf, unsay, recordUnsaid, recentUnsaid, saidSince, lastSaid, messagesByAuthor, seen, setSeen, forgetMember, anonymizeMember,
    webhook, webhooks, webhookAvatarsFor, moveRoomWebhooks, webhookCount, createWebhook, updateWebhook, rotateWebhook, deleteWebhook, webhookGithubSecret, writeWebhookMessage, editWebhookMessage, deleteWebhookMessage,
    customEmojis, customEmojiByName, customEmojiCount, addCustomEmoji, deleteCustomEmoji,
    events, event, eventCount, createEvent, updateEvent, deleteEvent, setEventRsvp,
    calendarTokenFor, memberForCalendarToken, hasReminderSent, markReminderSent,
    close: () => db.close(),
  }
}
