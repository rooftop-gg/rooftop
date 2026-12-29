import type { RoomNotifyMode } from '../../shared/home'
import { cleanCatchupSnippet, detectCatchupMediaKind, extractCatchupMediaPreview, type CatchupChannelItem, type CatchupLiveMember } from '../../shared/home-catchup'
import { webhookIdFromAuthor } from '../../shared/webhooks'
import type { MemberRow } from './store'
import type { Place } from './types'

/** What one member missed, room by room, for the home. */
export const openCatchup = (place: Place) => {
  const { given, store, voices } = place

  /** Read-only catch-up summary of every visible active channel (text + voice) for one member. */
  const catchupForMember = (
    member: MemberRow,
    opts?: {
      slug?: string
      roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode
    },
  ): CatchupChannelItem[] => {
    const placeInfo = place.page.info()
    const serverSlug = opts?.slug ?? given.slug ?? 'hub'
    const serverName = placeInfo.name || serverSlug
    const serverIcon = placeInfo.icon && placeInfo.icon.trim() ? placeInfo.icon.trim() : undefined
    const defaultNotify: RoomNotifyMode = given.open ? 'mentions' : 'all'
    const visible = place.rooms.channelsFor(member.id)
    const voiceChannels = visible.filter((c) => c.kind === 'voice' && !place.voice.isAfk(c) && place.rights.mayIn(member.id, c.id))
    const textChannels = visible.filter((c) => c.kind === 'text' && place.rights.mayIn(member.id, c.id))
    const textIds = textChannels.map((c) => c.id)
    const hiddenAuthorIds: string[] = []
    const hiddenAuthorSet = new Set<string>()
    for (const row of store.members()) {
      if (row.id !== member.id && (row.banned || (given.hiddenFrom && place.members.isHiddenMember(row.id, member.id)))) {
        hiddenAuthorIds.push(row.id)
        hiddenAuthorSet.add(row.id)
      }
    }
    // One's own messages are not catch-up news: exclude the requesting member alongside banned/hidden authors.
    const candidatesByChannel = store.latestChannelCandidates(textIds, 1, [...hiddenAuthorIds, member.id])
    const liveByVoice = new Map<string, CatchupLiveMember[]>()
    for (const [mId, voice] of voices) {
      // One's own seat is not news: the rail would show us « en vocal » on a server we left.
      if (!voice.channel || mId === member.id || hiddenAuthorSet.has(mId)) continue
      const row = store.member(mId)
      if (!row || row.banned || row.left) continue
      const av = place.members.avatarOf(row)
      const list = liveByVoice.get(voice.channel) ?? []
      list.push({ name: row.name, ...(av && av.trim() ? { avatar: av.trim() } : {}) })
      liveByVoice.set(voice.channel, list)
    }
    const avatarCache = new Map<string, string | undefined>()
    const authorAvatarOf = (authorId: string): string | undefined => {
      if (!authorId) return undefined
      if (avatarCache.has(authorId)) return avatarCache.get(authorId)
      const row = store.member(authorId)
      const raw = row ? place.members.avatarOf(row) : null
      const clean = raw && raw.trim() ? raw.trim() : undefined
      avatarCache.set(authorId, clean)
      return clean
    }
    const pickLatestVisible = (channelId: string) => candidatesByChannel.get(channelId)?.[0] ?? null
    const readStatsFor = (textChId: string): { unread: number; mentions: number; unreadAuthors?: number } => {
      const kept = store.readUpTo(member.id, textChId)
      const upTo = kept ?? place.reads.initialReadUpTo(member.id, textChId)
      const rawAfter = store.writtenAfter(textChId, member.id, upTo)
      const visibleAfter = rawAfter.filter((r) => !hiddenAuthorSet.has(r.author))
      if (!visibleAfter.length) return { unread: 0, mentions: 0 }
      const mentions = place.reads.countMentionsIn(member.id, textChId, visibleAfter)
      const unreadAuthors = visibleAfter.length > 1 ? new Set(visibleAfter.map((r) => r.author)).size : undefined
      return {
        unread: visibleAfter.length,
        mentions,
        ...(unreadAuthors && unreadAuthors > 1 ? { unreadAuthors } : {}),
      }
    }
    const checkMuted = (channelId: string, textChannelId: string): boolean => {
      if (!opts?.roomNotify) return false
      if (opts.roomNotify(channelId, defaultNotify) === 'muted') return true
      if (textChannelId !== channelId && opts.roomNotify(textChannelId, defaultNotify) === 'muted') return true
      return false
    }
    const makeItem = (
      channelId: string,
      textChannelId: string,
      channelName: string,
      channelKind: 'text' | 'voice',
      lastMsg: ReturnType<typeof pickLatestVisible>,
      liveMembersAll: CatchupLiveMember[],
    ): CatchupChannelItem | null => {
      const liveCount = liveMembersAll.length
      const muted = checkMuted(channelId, textChannelId)
      const rawStats = textIds.includes(textChannelId) ? readStatsFor(textChannelId) : { unread: 0, mentions: 0 }
      const unread = muted ? 0 : rawStats.unread
      const mentions = muted ? 0 : rawStats.mentions
      if (!lastMsg && liveCount === 0 && unread === 0 && mentions === 0) return null
      const mediaKind = lastMsg
        ? detectCatchupMediaKind({ text: lastMsg.text, kind: lastMsg.kind, files: lastMsg.files })
        : undefined
      const mediaPreview = lastMsg && mediaKind === 'image'
        ? extractCatchupMediaPreview({ text: lastMsg.text, files: lastMsg.files })
        : undefined
      const snippet = lastMsg
        ? cleanCatchupSnippet(lastMsg.text || (lastMsg.embedSnippet ?? ''))
        : ''
      const isWebhookAuthor = Boolean(lastMsg && webhookIdFromAuthor(lastMsg.author))
      const lastAuthorAvatar = lastMsg
        ? (isWebhookAuthor
          ? (lastMsg.hookAvatar ?? undefined)
          : (lastMsg.personaAvatar ?? (lastMsg.personaIsAlt ? undefined : authorAvatarOf(lastMsg.author))))
        : undefined
      const lastAuthorColor = isWebhookAuthor ? (lastMsg?.hookColor ?? undefined) : undefined
      return {
        serverSlug,
        serverName,
        ...(serverIcon ? { serverIcon } : {}),
        channelId,
        textChannelId,
        channelName,
        channelKind,
        unread,
        mentions,
        ...(muted ? { muted: true } : {}),
        ...(lastMsg ? { lastMessageId: lastMsg.id } : {}),
        lastAt: lastMsg?.at ?? (given.now ? given.now() : Date.now()),
        ...(lastMsg ? { lastAuthor: lastMsg.authorName } : {}),
        ...(lastAuthorAvatar ? { lastAuthorAvatar } : {}),
        ...(isWebhookAuthor ? { lastAuthorIsWebhook: true } : {}),
        ...(lastAuthorColor ? { lastAuthorColor } : {}),
        ...(snippet ? { lastSnippet: snippet } : {}),
        ...(mediaKind ? { lastMediaKind: mediaKind } : {}),
        ...(mediaPreview ? { lastMediaUrl: mediaPreview.url, ...(mediaPreview.count > 1 ? { lastMediaCount: mediaPreview.count } : {}) } : {}),
        ...(unread > 1 && rawStats.unreadAuthors ? { unreadAuthors: rawStats.unreadAuthors } : {}),
        liveCount,
        ...(liveCount > 0 ? { liveMembers: liveMembersAll.slice(0, 4) } : {}),
      }
    }

    const out: CatchupChannelItem[] = []
    for (const v of voiceChannels) {
      const liveMems = liveByVoice.get(v.id) ?? []
      const built = makeItem(v.id, v.id, v.name, 'voice', null, liveMems)
      if (built) out.push(built)
    }
    for (const t of textChannels) {
      const lastMsg = pickLatestVisible(t.id)
      const built = makeItem(t.id, t.id, t.name, 'text', lastMsg, [])
      if (built) out.push(built)
    }
    return out
  }

  return { catchupForMember }
}
