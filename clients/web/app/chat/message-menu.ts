/** A message's menu. */
import {
  extractInvites, replySnippet, gifIn, fileBadge, isImageType, type FileRef,
} from '../../../../shared/protocol'
import { onlyEmoji } from '../../runtime/emoji'
import { isGroupId } from '../../../../shared/home'
import { isBookmarked } from '../../../../shared/bookmarks'
import { parseMessageLinks } from '../../../../shared/links'
import { t } from '../../words'
import { copyPicture, kept, net, rooftop, saveAttachment, savePicture } from '../core'
import '../shell'
import {
  askRemove, bookmarks, dmDockReduce, followLink, friendNamed, getMsgTranslationState, home, inviteScope,
  channelCaps, lineEl, lineRights, menu, myName, openBoard, openDm, paint, personMenu,
  personOf, quickEmoji, react, redItem, reportItem, requestTranslateMessage, roomLink, rooms, searchState,
  setReply, showNoticeToast, startEdit, textOf, toggleMessageBookmark, tr, translateAvailable, translateScopeKey, whereKey,
} from '../index'
import type { TalkView } from './talk-view'

// The same lines in the menu of a private message and of a room's.
const pictureItems = (url: string): HTMLElement[] => [
  menu.item({ icon: 'copy', label: t.copyImage, run: () => { void copyPicture(url) } }),
  menu.item({ icon: 'download', label: t.downloadImage, run: () => { void savePicture(url) } }),
]
const linkItems = (href: string): HTMLElement[] => [
  menu.item({ icon: 'external-link', label: t.openLink, run: () => { void followLink(href) } }),
  menu.item({ icon: 'link', label: t.copyLink, run: () => { void rooftop.copy(href); showNoticeToast(t.copied) } }),
]
const fileItems = (file: FileRef, url: string): HTMLElement[] => {
  if (isImageType(file.type)) return pictureItems(url)
  const name = file.name || `rooftop-${file.id.slice(0, 8)}.${fileBadge(file).toLowerCase()}`
  return [menu.item({ icon: 'download', label: t.saveMedia, run: () => { void saveAttachment(url, name, file.type) } })]
}
/** Translate (where there is a scope to keep it in), then copy: nothing for a message without words. */
const textItems = (message: { id: number; text: string; e2ee?: unknown }, scope: string): HTMLElement[] => {
  const { id, text } = message
  if (!text.trim()) return []
  const copy = menu.item({ icon: 'copy', label: t.copyMessage, run: () => { void rooftop.copy(text); showNoticeToast(t.copied) } })
  if (!translateAvailable() || !scope || gifIn(text) || onlyEmoji(text)) return [copy]
  const entry = getMsgTranslationState(scope, id)?.entry
  const showingTr = Boolean(entry && !entry.showOriginal && !entry.sameLanguage)
  return [
    menu.item({
      icon: 'globe',
      label: showingTr ? tr("Voir l'original", 'Show original') : tr('Traduire', 'Translate'),
      run: () => { void requestTranslateMessage(scope, id, text, true, Boolean(message.e2ee)) },
    }),
    copy,
  ]
}
const removeItem = (view: TalkView, id: number): HTMLElement => redItem(menu.item({
  icon: 'trash-2',
  label: t.removeLine,
  run: (_button, event) => { const line = lineEl(view, id); if (event.shiftKey) askRemove(view, id, line, true); else setTimeout(() => askRemove(view, id, line)) },
}))

/** Chat message menu (room chat, DM, or group chat): quick reactions + full picker, reply, copy, download, author, delete, report. */
export function messageMenu(view: TalkView, id: number, x: number, y: number, anchor?: Element | null, clickedHref?: string, clickedFileId?: string): boolean {
  // The conversation of the menu, kept until one of its lines is pressed.
  const where = view.where()
  const { friend: other, channel: shownChannel } = where
  if (other) {
    const note = home.talk(other).notes.find((one) => one.id === id)
    if (!note) return false
    const firstFile = (clickedFileId ? note.files?.find((f) => f.id === clickedFileId) : undefined) ?? note.files?.[0]
    const imageFirst = Boolean(clickedFileId && firstFile && isImageType(firstFile.type))
    const firstLink = clickedHref || parseMessageLinks(extractInvites(note.text, inviteScope()).text, inviteScope()).segments.find((s) => s.type === 'link')?.href
    menu.openAt(x, y, (box) => {
      box.append(menu.emojis(
        quickEmoji(5),
        (emoji) => react(where, id, emoji),
        (btn) => openBoard('emoji', id, anchor ?? btn, view),
      ))
      box.append(menu.sep())
      if (imageFirst && firstFile) box.append(...pictureItems(home.file(firstFile.id)), menu.sep())
      const rights = lineRights(where, id)
      if (rights?.edit) box.append(menu.item({ icon: 'pencil', label: t.editLine, run: () => startEdit(view, id) }))
      box.append(menu.item({ icon: 'reply', label: t.reply, run: () => setReply(view, id) }))
      if (firstLink) box.append(...linkItems(firstLink))
      const dmSaved = isBookmarked(bookmarks, '', other, note.id)
      box.append(menu.item({
        icon: 'star',
        label: dmSaved ? tr('Retirer des favoris', 'Remove bookmark') : tr('Enregistrer dans les favoris', 'Save bookmark'),
        run: () => toggleMessageBookmark({
          spaceBase: '',
          channelId: other,
          channelName: isGroupId(other) ? (home.groups.get(other)?.name || tr('Groupe', 'Group')) : `@${home.friends.get(other)?.displayName || home.friends.get(other)?.name || personOf(other).name}`,
          msgId: note.id,
          author: note.persona?.name || (note.from === home.owner ? (home.displayName || kept.get('rooftop.name') || myName()) : personOf(note.from).name),
          text: replySnippet(note.text, note.files) || note.text,
          at: note.at,
          isDm: true,
        }),
      }))
      box.append(...textItems(note, translateScopeKey(other, null)))
      if (firstFile && !imageFirst) box.append(...fileItems(firstFile, home.file(firstFile.id)))
      box.append(menu.item({
        icon: 'eye-off',
        label: t.markUnread,
        run: () => {
          const upTo = Math.max(0, note.id - 1)
          home.read(other, upTo, true)
          // Left open, its small window would read it again at once.
          if (!view.main) { dmDockReduce(other); return }
          searchState.manualUnreadChannel = `dm:${other}`
          searchState.newSince = upTo
          paint()
        },
      }))
      box.append(menu.item({
        icon: note.pinned ? 'pin-off' : 'pin',
        label: note.pinned ? t.roomUnpinMsg : tr('Épingler le message', 'Pin message'),
        run: () => { home.pinDm(other, note.id, !note.pinned) },
      }))
      if (rights?.remove || note.from !== home.owner) {
        box.append(menu.sep())
        if (rights?.remove) box.append(removeItem(view, id))
        if (note.from !== home.owner) {
          box.append(reportItem((why) => home.report(note.from, why, note.id)))
        }
      }
    }, { tag: `msg:${other ?? ''}:${id}`, anchor, ariaLabel: t.menuMessage })
    return true
  }
  const message = shownChannel ? net.log(shownChannel).messages.find((m) => m.id === id) : undefined
  if (!message) return false
  const theirs = message.author !== net.me
  const author = theirs ? net.members.get(message.author) : undefined
  const firstFile = (clickedFileId ? message.files?.find((f) => f.id === clickedFileId) : undefined) ?? message.files?.[0]
  const imageFirst = Boolean(clickedFileId && firstFile && isImageType(firstFile.type))
  const firstLink = clickedHref || parseMessageLinks(extractInvites(message.text, inviteScope()).text, inviteScope()).segments.find((s) => s.type === 'link')?.href
  menu.openAt(x, y, (box) => {
    box.append(menu.emojis(
      quickEmoji(5),
      (emoji) => react(where, id, emoji),
      (btn) => openBoard('emoji', id, anchor ?? btn, view),
    ))
    box.append(menu.sep())
    if (imageFirst && firstFile) box.append(...pictureItems(net.file(firstFile.id)), menu.sep())
    const rights = lineRights(where, id)
    if (rights?.edit) box.append(menu.item({ icon: 'pencil', label: t.editLine, run: () => startEdit(view, id) }))
    box.append(menu.item({ icon: 'reply', label: t.reply, run: () => setReply(view, id) }))
    {
      const srcRoom = rooms().find((one) => textOf(one).channel?.id === message.channel)
      const srcCh = net.channels.find((one) => one.id === message.channel)
      const bmChannelId = srcRoom?.id || message.channel
      const bmSaved = isBookmarked(bookmarks, net.base, bmChannelId, message.id)
      box.append(menu.item({
        icon: 'star',
        label: bmSaved ? tr('Retirer des favoris', 'Remove bookmark') : tr('Enregistrer dans les favoris', 'Save bookmark'),
        run: () => toggleMessageBookmark({
          spaceBase: net.base,
          channelId: bmChannelId,
          channelName: srcRoom?.name || srcCh?.name || 'general',
          msgId: message.id,
          author: message.persona?.name || message.name,
          text: replySnippet(message.text, message.files) || message.text,
          at: message.at,
        }),
      }))
    }
    if (firstLink) box.append(...linkItems(firstLink))
    box.append(...textItems(message, shownChannel ? translateScopeKey(null, shownChannel) : ''))
    // A link that opens the room's text on this very line, for whoever may read it.
    const ofRoom = rooms().find((one) => textOf(one).channel?.id === message.channel)
    if (ofRoom) box.append(menu.item({ icon: 'link', label: t.copyMessageLink, run: () => { void rooftop.copy(`${roomLink(ofRoom.id)}&m=${id}`); showNoticeToast(t.copied) } }))
    box.append(menu.item({
      icon: 'eye-off',
      label: t.markUnread,
      run: () => {
        const upTo = Math.max(0, message.id - 1)
        searchState.manualUnreadChannel = message.channel
        searchState.newSince = upTo
        net.markRead(message.channel, upTo, true)
        paint()
      },
    }))
    if (firstFile && !imageFirst) box.append(...fileItems(firstFile, net.file(firstFile.id)))
    if (author) {
      if (author.id !== net.me && author.player) {
        const fr = friendNamed(author.name)
        const inc = !fr ? friendNamed(author.name, home.asks) : undefined
        const out = !fr && !inc ? friendNamed(author.name, home.asked) : undefined
        if (fr) {
          box.append(menu.item({
            icon: 'message-square',
            label: `${t.writeTo} · ${author.name}`,
            run: () => openDm(fr.id),
          }))
        } else if (inc) {
          box.append(menu.item({
            icon: 'user-check',
            label: tr('Accepter en ami et écrire', 'Accept friend & message'),
            run: () => { home.accept(inc.id); openDm(inc.id) },
          }))
        } else if (out) {
          box.append(menu.item({
            icon: 'x',
            label: t.cancelAsk,
            run: () => home.remove(out.id),
          }))
        } else {
          box.append(menu.item({
            icon: 'user-plus',
            label: `${t.addFriend} · ${author.name}`,
            run: () => { home.add(author.name); showNoticeToast(t.friendAsked) },
          }))
        }
      }
      box.append(menu.item({
        icon: 'user',
        label: `${t.viewProfile} · ${author.name}`,
        keepOpen: true,
        run: () => personMenu(author.id, x, y, anchor),
      }))
    }
    const activeForMsg = rooms().find((one) => textOf(one).channel?.id === shownChannel)
    if (activeForMsg && channelCaps(textOf(activeForMsg).channel ?? activeForMsg).pinMessages) {
      const isPinned = !!activeForMsg.pins?.includes(message.id)
      box.append(menu.item({
        icon: isPinned ? 'pin-off' : 'pin',
        label: isPinned ? t.roomUnpinMsg : tr('Épingler le message', 'Pin message'),
        run: () => net.send(isPinned ? { t: 'roomcfg', channel: activeForMsg.id, unpin: message.id } : { t: 'roomcfg', channel: activeForMsg.id, pin: message.id }),
      }))
    }
    if (rights?.remove || theirs) {
      box.append(menu.sep())
      if (rights?.remove) box.append(removeItem(view, id))
      if (theirs) box.append(reportItem((why) => net.send({ t: 'report', why, message: message.id })))
    }
  }, { tag: `msg:${whereKey(where)}:${id}`, anchor, ariaLabel: t.menuMessage })
  return true
}
