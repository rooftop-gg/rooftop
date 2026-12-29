/** The camera and saved recordings sent to the chat. */
import { accessWho } from '../../../../shared/roles'
import { play as sound } from '../../runtime/sounds'
import { UPLOAD_MAX } from '../../../../shared/protocol'
import { createRecorder, type SavedMedia, buildRecordingFilename } from '../../runtime/recorder'
import { cleanClipFilename } from '../../runtime/clip-film'
import { t } from '../../words'
import { kept, net, voice } from '../core'
import { uploadErrorReason } from '../chat/upload-reason'
import '../shell'
import {
  conversation, home, maySay, myRoom, openRoomChat, paint, paintControls, personOf, reportTelemetry, roomMembers,
  SCREENS_AT_ONCE, scrollToEnd, searchState, sendStagedWithE2ee, showNoticeToast, showPermissionBlockedToast, talkName, talksHere, thumb,
  voiceAway,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const cameraState = {} as {
  pinnedCams: string[]
}

// ---- Webcam spotlight + Meeting Recording & Instant Moment Clips ----

cameraState.pinnedCams = []
export function togglePinCam(id: string): void {
  if (cameraState.pinnedCams.includes(id)) cameraState.pinnedCams = cameraState.pinnedCams.filter((one) => one !== id)
  else cameraState.pinnedCams = [...cameraState.pinnedCams, id].slice(-SCREENS_AT_ONCE)
  paint()
}

let camBusy = false
export async function toggleCamera(): Promise<void> {
  if (camBusy) return
  if (!(voice.channel || voice.call)) return
  if (voice.channel && !talksHere()) return
  camBusy = true
  try {
    if (voice.camera) {
      await voice.setCamera(false)
      sound('tick')
    } else {
      await voice.setCamera(true)
      reportTelemetry('feat_webcam', voice.call ? 'dm' : 'room')
      sound('tick')
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    console.warn('[camera] failed to start', error)
    if (/NotAllowed|Permission|Security/i.test(name)) showPermissionBlockedToast('camera')
    else if (/NotReadable|TrackStart/i.test(name)) showNoticeToast(t.camBusy, 'warn')
    else if (/NotFound|DevicesNotFound/i.test(name)) showNoticeToast(t.camNoDevice, 'warn')
    else showNoticeToast(t.camFailed, 'warn')
  } finally {
    camBusy = false
    paintControls()
    paint()
  }
}

const nameForMedia = (id: string): string => {
  if (!id) return kept.get('rooftop.name') || 'Rooftop'
  if (voice.call) return personOf(id).name
  return net.members.get(id)?.name ?? voice.livePeers.get(id)?.name ?? kept.get('rooftop.name') ?? 'Rooftop'
}
export const activeMediaContext = (): string => {
  if (voice.call) return talkName(voice.call)
  return myRoom()?.name ?? net.info?.name ?? 'Rooftop'
}
const activeMediaParticipants = (): string[] => {
  if (voice.call) return (home.calls.get(voice.call) ?? []).map((p) => personOf(p.id).name)
  if (voice.channel) return roomMembers(voice.channel).map((m) => m.name)
  return []
}

const noClipsPeers = (): ReadonlySet<string> => {
  const out = new Set<string>()
  if (voice.call) {
    for (const seat of home.calls.get(voice.call) ?? []) {
      if (seat.noClips) out.add(seat.id)
    }
    return out
  }
  for (const m of net.members.values()) {
    if (!m.left && m.voice?.noClips) out.add(m.id)
  }
  return out
}

const serverRecorders = (): Array<{ id: string; name: string }> => {
  const out: Array<{ id: string; name: string }> = []
  if (voice.call) {
    for (const seat of home.calls.get(voice.call) ?? []) {
      if (seat.id !== home.me && seat.recording) {
        out.push({ id: seat.id, name: personOf(seat.id).name || nameForMedia(seat.id) })
      }
    }
    return out
  }
  if (!voice.channel) return out
  for (const m of net.members.values()) {
    if (!m.left && m.id !== net.me && m.voice?.channel === voice.channel && m.voice?.recording) {
      out.push({ id: m.id, name: m.name || nameForMedia(m.id) })
    }
  }
  return out
}

export const recorder = createRecorder(voice, {
  getName: nameForMedia,
  getContext: activeMediaContext,
  getParticipants: activeMediaParticipants,
  isPhone: thumb,
  getNoClipsPeers: noClipsPeers,
  getServerRecorders: serverRecorders,
})
net.on((message) => {
  if (message.t === 'welcome' || message.t === 'member') recorder.syncAudioConsent()
})
home.onChange(() => {
  if (voice.call) recorder.syncAudioConsent()
})

/**
 * Text channel to post a saved recording into:
 * - The currently viewed writable text channel (explicit user choice), OR
 * - When currently in an open (`access === 'all'`) voice room on the SAME server (never a DM call, never cross-server,
 *   and never from a restricted voice room into a wider audience), the first open writable text channel on that server.
 */
const mediaTextChannel = (withFiles: boolean): string | null => {
  if (searchState.shownChannel) {
    const shown = net.channels.find((ch) => ch.id === searchState.shownChannel && ch.kind === 'text')
    return shown && maySay(shown, withFiles) ? shown.id : null
  }
  if (voice.call || !voice.channel || voiceAway()) return null
  const activeVoice = myRoom()
  if (!activeVoice || accessWho(activeVoice) !== 'all') return null
  return net.channels.find((ch) => ch.kind === 'text' && accessWho(ch) === 'all' && maySay(ch, withFiles))?.id ?? null
}

export const canSendMediaToChat = (): boolean => !!(conversation() || mediaTextChannel(true))
export function mediaChatTarget(): { label: string; encrypted: boolean; isDm: boolean } | null {
  const conv = conversation()
  if (conv) {
    return {
      label: talkName(conv) || conv,
      encrypted: home.isDmE2eeEnabled(conv),
      isDm: true,
    }
  }
  const ch = mediaTextChannel(true)
  if (!ch) return null
  const channel = net.channels.find((c) => c.id === ch)
  return {
    label: channel ? `#${channel.name}` : `#${ch}`,
    encrypted: channel?.encrypted === true,
    isDm: false,
  }
}
export async function sendSavedMediaToChat(media: SavedMedia, title: string): Promise<boolean> {
  const conv = conversation()
  const ch = !conv ? mediaTextChannel(true) : null
  if (!conv && !ch) return false
  if (media.size > UPLOAD_MAX) { showNoticeToast(t.clipTooLarge, 'warn'); return false }
  const targetConn = !conv ? net.current : null
  const targetBase = !conv ? net.base : ''
  const wasViewingText = Boolean(searchState.shownChannel)
  const filename = media.kind === 'clip' && media.hasVideo
    ? cleanClipFilename(title, media.ext)
    : buildRecordingFilename(title, media.ext)
  const caption = media.kind === 'clip' ? `${title}` : title
  try {
    // An encrypted conversation or room takes it encrypted, file included.
    const item = { file: new File([media.blob], filename, { type: media.mimeType }), image: false, video: media.hasVideo, width: media.width, height: media.height }
    if (await sendStagedWithE2ee({ friend: conv, channel: ch, items: [item], text: caption, onFileProgress: () => undefined }) === 'handled') {
      if (!conv && ch && targetConn && !wasViewingText && net.current === targetConn && !searchState.shownChannel) openRoomChat(targetBase, ch)
      scrollToEnd()
      showNoticeToast(t.clipSent)
      return true
    }
    const uploaded = conv
      ? await home.uploadFile(media.blob, filename, media.width, media.height)
      : await targetConn!.uploadFile(media.blob, filename, media.width, media.height)
    if (conv) home.say(conv, caption, [uploaded.id])
    else if (ch && targetConn) {
      targetConn.say(ch, caption, [uploaded.id])
      if (!wasViewingText && net.current === targetConn && !searchState.shownChannel) openRoomChat(targetBase, ch)
    }
    scrollToEnd()
    showNoticeToast(t.clipSent)
    return true
  } catch (error) {
    console.warn('[clip:upload]', error)
    showNoticeToast(uploadErrorReason(error), 'warn')
    return false
  }
}

